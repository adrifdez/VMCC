import { Queue } from "bullmq";
import { config } from "./config";
import type { Mission } from "./orchestrator";
import type { WorkerResult } from "./worker-runner";

export const redis = { url: config.redisUrl };

export const missionsQueue = new Queue<Mission>("missions", {
  connection: redis,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 10_000 },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
  },
});

export const resultsQueue = new Queue<WorkerResult>("results", {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: { count: 500 },
  },
});

export const notifyQueue = new Queue<{ chatId: number; text: string }>(
  "notify",
  {
    connection: redis,
    defaultJobOptions: {
      attempts: 3,
      removeOnComplete: { count: 200 },
    },
  },
);
