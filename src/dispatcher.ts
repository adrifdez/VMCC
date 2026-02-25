import { Worker as BullWorker, type Job } from "bullmq";
import {
  askOrchestrator,
  type Mission,
  type OrchestratorDecision,
} from "./orchestrator";
import {
  runWorker,
  activeWorkers,
  cancelWorker,
  type WorkerResult,
} from "./worker-runner";
import { redis, missionsQueue, resultsQueue } from "./queues";
import { addHistory } from "./db";
import { projectsSummary } from "./projects";

// Pending requests: tracks missions and results per user request
type PendingRequest = {
  chatId: number;
  messageId: number;
  userId: number;
  missions: Map<string, Mission>;
  results: Map<string, WorkerResult>;
  sendReply: (text: string) => Promise<void>;
};

const pending = new Map<string, PendingRequest>();

// Extend Mission with internal routing field
type MissionJob = Mission & { _requestId: string };
type ResultJob = WorkerResult & { _requestId: string };

/**
 * Punto de entrada: un mensaje del usuario.
 */
export async function handleMessage(
  userId: number,
  chatId: number,
  messageId: number,
  message: string,
  sendReply: (text: string) => Promise<void>,
) {
  addHistory(userId, "user", message);

  const enrichedInput = buildOrchestratorInput(userId, message);
  const decision = await askOrchestrator(enrichedInput);

  // Reply inmediato al usuario
  if (decision.user_reply) {
    await sendReply(decision.user_reply);
  }

  // Si no hay misiones, ya está
  if (!decision.missions?.length) {
    if (decision.user_reply) {
      addHistory(userId, "assistant", decision.user_reply);
    }
    return;
  }

  // Registrar request y encolar misiones
  const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  pending.set(requestId, {
    chatId,
    messageId,
    userId,
    missions: new Map(decision.missions.map((m) => [m.id, m])),
    results: new Map(),
    sendReply,
  });

  await enqueueMissions(requestId, decision.missions);
}

/**
 * Returns formatted status of active workers and pending requests.
 */
export function getStatus(): string {
  const lines: string[] = [];

  if (activeWorkers.size > 0) {
    lines.push("Workers activos:");
    for (const [id, w] of activeWorkers) {
      const elapsed = ((Date.now() - w.startedAt) / 1000).toFixed(0);
      const idle = ((Date.now() - w.lastActivity) / 1000).toFixed(0);
      lines.push(
        `  [${id}] ${w.project} (${elapsed}s, idle ${idle}s) — ${w.lastAction}`,
      );
    }
  } else {
    lines.push("Sin workers activos.");
  }

  if (pending.size > 0) {
    lines.push("");
    lines.push("Requests pendientes:");
    for (const [id, p] of pending) {
      lines.push(
        `  ${id}: ${p.results.size}/${p.missions.size} misiones completadas`,
      );
    }
  }

  return lines.join("\n");
}

/**
 * Cancel a running mission by id. Returns true if found and killed.
 */
export function cancelMission(missionId: string): boolean {
  return cancelWorker(missionId);
}

// --- Internal ---

function buildOrchestratorInput(userId: number, message: string): string {
  const parts: string[] = [];

  parts.push("=== PROYECTOS DISPONIBLES ===");
  parts.push(projectsSummary());
  parts.push("");

  if (activeWorkers.size > 0) {
    parts.push("=== WORKERS ACTIVOS ===");
    for (const [id, w] of activeWorkers) {
      const elapsed = ((Date.now() - w.startedAt) / 1000).toFixed(0);
      parts.push(`- [${id}] ${w.project}: ${w.prompt} (${elapsed}s)`);
    }
    parts.push("");
  }

  if (pending.size > 0) {
    parts.push("=== REQUESTS PENDIENTES ===");
    for (const [id, p] of pending) {
      parts.push(
        `- ${id}: ${p.results.size}/${p.missions.size} misiones completadas`,
      );
    }
    parts.push("");
  }

  parts.push(`=== MENSAJE DEL USUARIO (id:${userId}) ===`);
  parts.push(message);

  return parts.join("\n");
}

async function enqueueMissions(requestId: string, missions: Mission[]) {
  const ready = missions.filter((m) => !m.depends_on);
  const waiting = missions.filter((m) => m.depends_on);

  for (const mission of ready) {
    await missionsQueue.add(
      `mission:${mission.id}`,
      { ...mission, _requestId: requestId } as MissionJob,
      {
        priority: mission.priority ?? 5,
        jobId: `${requestId}:${mission.id}`,
      },
    );
  }

  // Dependientes: delay largo, se promueven al completar su dependencia
  for (const mission of waiting) {
    await missionsQueue.add(
      `mission:${mission.id}`,
      { ...mission, _requestId: requestId } as MissionJob,
      {
        priority: mission.priority ?? 5,
        jobId: `${requestId}:${mission.id}`,
        delay: 365 * 24 * 60 * 60 * 1000,
      },
    );
  }
}

/**
 * Mission Worker: ejecuta Claude Code por proyecto.
 * lockDuration alta + auto-renewal para workers indefinidos.
 */
export function startMissionWorker() {
  const worker = new BullWorker<MissionJob>(
    "missions",
    async (job: Job<MissionJob>) => {
      const {
        id,
        project,
        prompt,
        context,
        model_override,
        max_turns_override,
        _requestId,
      } = job.data;

      console.log(
        `[mission] ${id} → proyecto ${project}: ${prompt.slice(0, 80)}...`,
      );

      const result = await runWorker(id, project, prompt, {
        context,
        modelOverride: model_override,
        maxTurnsOverride: max_turns_override,
      });

      // Enviar resultado a la cola de resultados
      await resultsQueue.add(`result:${id}`, {
        ...result,
        _requestId,
      } as ResultJob);

      console.log(
        `[mission] ${id} ${result.success ? "OK" : "FAIL"} ` +
          `(${(result.durationMs / 1000).toFixed(1)}s` +
          `${result.costUsd ? ` · $${result.costUsd.toFixed(4)}` : ""})`,
      );

      return result;
    },
    {
      connection: redis,
      concurrency: 3,
      lockDuration: 10 * 60_000, // 10 min lock
      // BullMQ auto-renews at lockDuration/2 by default
      // This means the lock renews every 5 min, letting jobs run indefinitely
    },
  );

  worker.on("error", (err) => console.error("[mission-worker]", err));
  console.log("[mission-worker] Listo (concurrency: 3)");
  return worker;
}

/**
 * Results Watcher: recoge resultados y decide si un request está completo.
 */
export function startResultsWatcher() {
  const worker = new BullWorker<ResultJob>(
    "results",
    async (job: Job<ResultJob>) => {
      const result = job.data;
      const request = pending.get(result._requestId);
      if (!request) return;

      request.results.set(result.missionId, result);

      // Promover misiones dependientes
      await promoteDependents(result._requestId, result.missionId);

      console.log(
        `[results] ${result._requestId}: ` +
          `${request.results.size}/${request.missions.size} completadas`,
      );

      // ¿Todas listas?
      if (request.results.size >= request.missions.size) {
        await deliverFinalResults(result._requestId);
      }
    },
    {
      connection: redis,
      concurrency: 10,
    },
  );

  worker.on("error", (err) => console.error("[results-watcher]", err));
  console.log("[results-watcher] Escuchando");
  return worker;
}

async function promoteDependents(
  requestId: string,
  completedMissionId: string,
) {
  const request = pending.get(requestId);
  if (!request) return;

  for (const [id, mission] of request.missions) {
    if (mission.depends_on === completedMissionId) {
      const jobId = `${requestId}:${id}`;
      const job = await missionsQueue.getJob(jobId);
      if (job) {
        await job.promote();
        console.log(
          `[dispatcher] Promovida misión ${id} (dependía de ${completedMissionId})`,
        );
      }
    }
  }
}

async function deliverFinalResults(requestId: string) {
  const request = pending.get(requestId);
  if (!request) return;

  const summary = Array.from(request.results.entries())
    .map(([id, r]) => {
      const status = r.success ? "OK" : `FAIL: ${r.error}`;
      const cost = r.costUsd ? ` · $${r.costUsd.toFixed(4)}` : "";
      const time = `${(r.durationMs / 1000).toFixed(1)}s`;
      const output =
        r.output.length > 800 ? r.output.slice(0, 800) + "..." : r.output;
      return `[${id}] (${r.project}) ${status} (${time}${cost})\n${output}`;
    })
    .join("\n\n---\n\n");

  // Orquestador sintetiza resultados
  const feedback = await askOrchestrator(
    `[RESULTADOS COMPLETADOS — request ${requestId}]\n\n${summary}\n\n` +
      `Sintetiza los resultados para el usuario. ` +
      `Si necesitas más trabajo, puedes asignar nuevas misiones.`,
  );

  if (feedback.user_reply) {
    await request.sendReply(feedback.user_reply);
    addHistory(request.userId, "assistant", feedback.user_reply);
  }

  // Encadenamiento: el orquestador puede asignar más misiones
  if (feedback.missions?.length) {
    const chainId = `${requestId}-chain`;
    pending.set(chainId, {
      ...request,
      missions: new Map(feedback.missions.map((m) => [m.id, m])),
      results: new Map(),
    });
    await enqueueMissions(chainId, feedback.missions);
  }

  pending.delete(requestId);
}
