import { config } from "./config";

let locked = false;
let firstRun = true;
const queue: Array<{
  input: string;
  resolve: (r: OrchestratorDecision) => void;
  reject: (e: Error) => void;
}> = [];

export type Mission = {
  id: string;
  project: string;
  prompt: string;
  priority?: number;
  depends_on?: string;
  context?: string;
  model_override?: string;
  max_turns_override?: number;
};

export type OrchestratorDecision = {
  thinking: string;
  missions: Mission[];
  user_reply?: string;
  update_state?: Record<string, unknown>;
};

/**
 * Llama al orquestador. Mutex garantiza una sola invocación a la vez.
 * Cola FIFO para llamadas concurrentes.
 */
export function askOrchestrator(
  input: string,
): Promise<OrchestratorDecision> {
  return new Promise((resolve, reject) => {
    queue.push({ input, resolve, reject });
    drain();
  });
}

async function drain() {
  if (locked || queue.length === 0) return;
  locked = true;
  const { input, resolve, reject } = queue.shift()!;

  try {
    const decision = await invoke(input);
    resolve(decision);
  } catch (err) {
    reject(err as Error);
  } finally {
    locked = false;
    if (queue.length > 0) drain();
  }
}

async function invoke(input: string): Promise<OrchestratorDecision> {
  const args = [
    config.claudeBin,
    "-p",
    input,
    "--output-format",
    "stream-json",
  ];

  if (firstRun) {
    const systemPrompt = await loadSystemPrompt();
    args.push("--system-prompt", systemPrompt);
    firstRun = false;
  } else {
    args.push("--continue");
  }

  // Orquestador: solo piensa, no ejecuta. Turns bajo.
  args.push("--max-turns", "5");

  const proc = Bun.spawn(args, {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });

  const timer = setTimeout(() => proc.kill("SIGTERM"), 90_000);
  const raw = await collectOutput(proc);
  clearTimeout(timer);
  await proc.exited;

  return parseDecision(raw);
}

async function collectOutput(
  proc: ReturnType<typeof Bun.spawn>,
): Promise<string> {
  const stdout = proc.stdout as ReadableStream<Uint8Array>;
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const d = JSON.parse(line);
        if (d.type === "assistant") {
          for (const b of d.content ?? []) {
            if (b.type === "text") chunks.push(b.text);
          }
        } else if (d.type === "result" && d.result) {
          chunks.push(d.result);
        }
      } catch {
        // skip non-JSON lines
      }
    }
  }
  return chunks.join("\n");
}

function parseDecision(raw: string): OrchestratorDecision {
  const match =
    raw.match(/```json\s*([\s\S]*?)```/) ||
    raw.match(/(\{[\s\S]*"missions"[\s\S]*\})/);

  if (match) {
    try {
      const parsed = JSON.parse(match[1]);
      return {
        thinking: parsed.thinking ?? "",
        missions: parsed.missions ?? [],
        user_reply: parsed.user_reply ?? parsed.userReply,
        update_state: parsed.update_state,
      };
    } catch {
      // fall through to fallback
    }
  }

  return {
    thinking: "",
    missions: [],
    user_reply: raw.trim() || "(sin respuesta)",
  };
}

async function loadSystemPrompt(): Promise<string> {
  return Bun.file("system/ORCHESTRATOR.md").text();
}
