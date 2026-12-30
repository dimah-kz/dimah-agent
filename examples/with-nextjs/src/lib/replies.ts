import type { UIMessage } from "ai";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";

interface AppData {
  replies: { id: string; subject: string; text: string };
  handoffs: { attempt: string; text: string };
}

// Use the same in-process lifetime as the example's auth and usage data.
// Kysely gets its own writer to avoid sharing a transaction with Drizzle.
function openAppDb() {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE replies (id TEXT PRIMARY KEY, subject TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE handoffs (attempt TEXT PRIMARY KEY, text TEXT NOT NULL);
  `);
  return new Kysely<AppData>({ dialect: new SqliteDialect({ database }) });
}

const state = globalThis as typeof globalThis & {
  exampleAppDb?: Kysely<AppData>;
};
export function appDb() {
  return (state.exampleAppDb ??= openAppDb());
}

export async function saveReply(subject: string, message: UIMessage) {
  const text = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  if (!text.trim()) return;
  await appDb()
    .insertInto("replies")
    .values({ id: message.id, subject, text })
    .execute();
}
