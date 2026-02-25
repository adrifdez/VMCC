import { appendFileSync, mkdirSync } from "fs";
import { config } from "./config";
import { getProject, type ProjectConfig } from "./projects";

export type WorkerResult = {
  missionId: string;
  project: string;
  success: boolean;
  output: string;
  error?: string;
  sessionId?: string;
  costUsd?: number;
  durationMs: number;
};

export type WorkerHeartbeat = {
  missionId: string;
  project: string;
  prompt: string;
  startedAt: number;
  lastActivity: number;
  lastAction: string;
  pid: number | undefined;
};

// Active workers registry — exported for status queries
export const activeWorkers = new Map<string, WorkerHeartbeat>();

// Running processes — exported for cancel support
export const workerProcesses = new Map<
  string,
  ReturnType<typeof Bun.spawn>
>();

/**
 * Lanza una instancia de Claude Code en el directorio de un proyecto.
 * Es un Claude Code COMPLETO: piensa, decide, ejecuta, itera.
 * NO tiene timeout — corre hasta que Claude Code termine naturalmente.
 */
export async function runWorker(
  missionId: string,
  projectKey: string,
  prompt: string,
  options?: {
    context?: string;
    modelOverride?: string;
    maxTurnsOverride?: number;
  },
): Promise<WorkerResult> {
  const project = getProject(projectKey);
  if (!project) {
    return {
      missionId,
      project: projectKey,
      success: false,
      output: "",
      error: `Proyecto desconocido: ${projectKey}`,
      durationMs: 0,
    };
  }

  const start = performance.now();
  const fullPrompt = buildWorkerPrompt(prompt, project, options?.context);

  const args = [
    config.claudeBin,
    "-p",
    fullPrompt,
    "--output-format",
    "stream-json",
    "--dangerously-skip-permissions",
  ];

  const maxTurns = options?.maxTurnsOverride ?? project.max_turns;
  if (maxTurns) {
    args.push("--max-turns", String(maxTurns));
  }

  const model = options?.modelOverride ?? project.model ?? config.defaultModel;
  if (model) args.push("--model", model);

  if (project.allowed_tools?.length) {
    args.push("--allowedTools", ...project.allowed_tools);
  }
  if (project.disallowed_tools?.length) {
    args.push("--disallowedTools", ...project.disallowed_tools);
  }

  const proc = Bun.spawn(args, {
    cwd: project.path,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });

  // Register in active workers
  const heartbeat: WorkerHeartbeat = {
    missionId,
    project: projectKey,
    prompt: prompt.slice(0, 120),
    startedAt: Date.now(),
    lastActivity: Date.now(),
    lastAction: "iniciando...",
    pid: proc.pid,
  };
  activeWorkers.set(missionId, heartbeat);
  workerProcesses.set(missionId, proc);

  // Log file
  const logPath = initLogFile(missionId);

  const chunks: string[] = [];
  let sessionId: string | undefined;
  let costUsd: number | undefined;

  try {
    const stdout = proc.stdout as ReadableStream<Uint8Array>;
    const reader = stdout.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;

        // Write raw line to log
        appendFileSync(logPath, line + "\n");

        try {
          const d = JSON.parse(line);

          // Update heartbeat
          heartbeat.lastActivity = Date.now();

          if (d.type === "assistant") {
            for (const b of d.content ?? []) {
              if (b.type === "text") {
                chunks.push(b.text);
                heartbeat.lastAction = b.text.slice(0, 80);
              } else if (b.type === "tool_use") {
                heartbeat.lastAction = `${b.name}: ${JSON.stringify(b.input).slice(0, 60)}`;
              }
            }
          } else if (d.type === "result") {
            if (d.session_id) sessionId = d.session_id;
            if (d.cost_usd != null) costUsd = d.cost_usd;
            if (d.result) chunks.push(d.result);
          }
        } catch {
          // skip non-JSON lines
        }
      }
    }
  } finally {
    activeWorkers.delete(missionId);
    workerProcesses.delete(missionId);
  }

  const exitCode = await proc.exited;

  return {
    missionId,
    project: projectKey,
    success: exitCode === 0,
    output: chunks.join("\n"),
    error: exitCode !== 0 ? `Exit code: ${exitCode}` : undefined,
    sessionId,
    costUsd,
    durationMs: performance.now() - start,
  };
}

/**
 * Cancela un worker enviando SIGTERM a su proceso.
 */
export function cancelWorker(missionId: string): boolean {
  const proc = workerProcesses.get(missionId);
  if (!proc) return false;
  proc.kill("SIGTERM");
  return true;
}

function buildWorkerPrompt(
  prompt: string,
  project: ProjectConfig,
  extraContext?: string,
): string {
  const parts: string[] = [];

  parts.push(`Estás trabajando en el proyecto: ${project.description}`);
  parts.push(`Stack: ${project.stack}`);
  parts.push(`Directorio: ${project.path}`);

  if (project.test) parts.push(`Tests: ${project.test}`);
  if (project.deploy) parts.push(`Deploy: ${project.deploy}`);

  parts.push("");

  if (extraContext) {
    parts.push("Contexto adicional del orquestador:");
    parts.push(extraContext);
    parts.push("");
  }

  parts.push("Tu misión:");
  parts.push(prompt);
  parts.push("");
  parts.push("Cuando termines, resume brevemente qué hiciste y el resultado.");

  return parts.join("\n");
}

function initLogFile(missionId: string): string {
  mkdirSync(config.logsDir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = `${config.logsDir}/${missionId}--${ts}.log`;
  appendFileSync(logPath, `=== Mission: ${missionId} @ ${new Date().toISOString()} ===\n`);
  return logPath;
}
