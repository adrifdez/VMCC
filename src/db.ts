import { Database } from "bun:sqlite";
import { config } from "./config";

let db: Database;

export function initDb() {
  const path = `${config.dataDir}/agent.db`;
  db = new Database(path, { create: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run(`
    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);
  console.log("[db] SQLite listo:", path);
}

export function addHistory(userId: number, role: string, content: string) {
  db.run(
    "INSERT INTO history (user_id, role, content) VALUES (?, ?, ?)",
    [userId, role, content],
  );
}

export function getHistory(
  userId: number,
  limit = 20,
): Array<{ role: string; content: string; created_at: string }> {
  return db
    .query(
      "SELECT role, content, created_at FROM history WHERE user_id = ? ORDER BY id DESC LIMIT ?",
    )
    .all(userId, limit) as Array<{
    role: string;
    content: string;
    created_at: string;
  }>;
}
