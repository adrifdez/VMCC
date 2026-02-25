import { mkdirSync } from "fs";
import { config } from "./config";
import { initDb } from "./db";
import { loadProjects } from "./projects";
import { startMissionWorker, startResultsWatcher } from "./dispatcher";
import { startBridge } from "./bridge";
import { startCli } from "./cli";

console.log("Claude VM Agent v4");

// Ensure data dirs exist
mkdirSync(config.dataDir, { recursive: true });
mkdirSync(config.logsDir, { recursive: true });

initDb();
loadProjects();

const missionWorker = startMissionWorker();
const resultsWatcher = startResultsWatcher();

console.log("  Orquestador: Claude Code singleton --continue");
console.log("  Workers: Claude Code por proyecto (x3 concurrentes)");
console.log("  Colas: BullMQ (missions → results → notify)");

// Telegram bridge
let bridge: ReturnType<typeof startBridge> | null = null;
const cliMode = process.argv.includes("--cli");

if (config.telegramToken && !cliMode) {
  bridge = startBridge();
}

// CLI interface
let cli: ReturnType<typeof startCli> | null = null;
if (cliMode || !config.telegramToken) {
  cli = startCli();
}

console.log("Sistema operativo\n");

// Graceful shutdown
const cleanup = async () => {
  console.log("\nCerrando...");
  await missionWorker.close();
  await resultsWatcher.close();
  if (bridge) {
    await bridge.notifyWorker.close();
    bridge.bot.stop();
  }
  if (cli) cli.close();
  process.exit(0);
};

process.on("SIGINT", cleanup);
process.on("SIGTERM", cleanup);
