import { Bot } from "grammy";
import { Worker as BullWorker, type Job } from "bullmq";
import { config } from "./config";
import { handleMessage, getStatus, cancelMission } from "./dispatcher";
import { redis, notifyQueue } from "./queues";

export function startBridge() {
  const bot = new Bot(config.telegramToken);

  // Auth middleware
  bot.use(async (ctx, next) => {
    if (!ctx.from?.id || !config.authorizedUsers.includes(ctx.from.id)) return;
    await next();
  });

  // /status command
  bot.command("status", async (ctx) => {
    await ctx.reply(getStatus() || "Sistema en espera.");
  });

  // /cancel command
  bot.command("cancel", async (ctx) => {
    const missionId = ctx.match?.trim();
    if (!missionId) {
      await ctx.reply("Uso: /cancel <mission-id>");
      return;
    }
    const ok = cancelMission(missionId);
    await ctx.reply(
      ok
        ? `Cancelando misión ${missionId}...`
        : `No se encontró misión activa: ${missionId}`,
    );
  });

  // Messages
  bot.on("message:text", async (ctx) => {
    const sendReply = async (text: string) => {
      for (const chunk of split(text, 4000)) {
        await ctx.api.sendMessage(ctx.chat.id, chunk, {
          reply_parameters: { message_id: ctx.message.message_id },
        });
      }
    };

    await ctx.reply("...", {
      reply_parameters: { message_id: ctx.message.message_id },
    });

    try {
      await handleMessage(
        ctx.from!.id,
        ctx.chat.id,
        ctx.message.message_id,
        ctx.message.text,
        sendReply,
      );
    } catch (err) {
      await ctx.reply(`Error: ${(err as Error).message}`);
    }
  });

  // Notification worker
  const notifyWorker = new BullWorker<{ chatId: number; text: string }>(
    "notify",
    async (job: Job<{ chatId: number; text: string }>) => {
      for (const chunk of split(job.data.text, 4000)) {
        await bot.api.sendMessage(job.data.chatId, chunk);
      }
    },
    { connection: redis, concurrency: 3 },
  );

  bot.start();
  console.log("[bridge] Telegram listo");
  return { bot, notifyWorker };
}

function split(t: string, n: number): string[] {
  if (t.length <= n) return [t];
  const chunks: string[] = [];
  let rest = t;
  while (rest.length > 0) {
    if (rest.length <= n) {
      chunks.push(rest);
      break;
    }
    let s = rest.lastIndexOf("\n", n);
    if (s < n * 0.5) s = rest.lastIndexOf(" ", n);
    if (s === -1) s = n;
    chunks.push(rest.slice(0, s));
    rest = rest.slice(s).trimStart();
  }
  return chunks;
}
