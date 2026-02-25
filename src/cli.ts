import * as readline from "readline";
import { handleMessage, getStatus, cancelMission } from "./dispatcher";

export function startCli() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const userId = 1;
  const chatId = 0;
  let messageId = 0;

  const sendReply = async (text: string) => {
    console.log(`\n${text}\n`);
  };

  console.log("[cli] Interfaz CLI lista. Escribe un mensaje o un comando.");
  console.log("[cli] Comandos: /status, /cancel <id>, /quit\n");

  const prompt = () => rl.question("> ", onLine);

  const onLine = async (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) {
      prompt();
      return;
    }

    if (trimmed === "/quit" || trimmed === "/exit") {
      console.log("Saliendo...");
      rl.close();
      process.exit(0);
    }

    if (trimmed === "/status") {
      console.log(`\n${getStatus()}\n`);
      prompt();
      return;
    }

    if (trimmed.startsWith("/cancel ")) {
      const missionId = trimmed.slice(8).trim();
      const ok = cancelMission(missionId);
      console.log(
        ok
          ? `Cancelando misión ${missionId}...`
          : `No se encontró misión activa: ${missionId}`,
      );
      prompt();
      return;
    }

    messageId++;
    console.log("Pensando...");

    try {
      await handleMessage(userId, chatId, messageId, trimmed, sendReply);
    } catch (err) {
      console.error(`Error: ${(err as Error).message}`);
    }

    prompt();
  };

  prompt();
  return rl;
}
