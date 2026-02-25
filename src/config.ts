const env = process.env;

export const config = {
  telegramToken: env.TELEGRAM_TOKEN ?? "",
  authorizedUsers: (env.AUTHORIZED_USERS ?? "")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => !isNaN(n)),
  redisUrl: env.REDIS_URL ?? "redis://127.0.0.1:6379",
  claudeBin: env.CLAUDE_BIN ?? "claude",
  defaultModel: env.DEFAULT_MODEL ?? "sonnet",
  dataDir: env.DATA_DIR ?? "data",
  logsDir: env.LOGS_DIR ?? "data/logs",
};
