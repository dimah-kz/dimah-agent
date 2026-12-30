import type { UIMessage } from "ai";
import type { TurnDetails } from "@dimah-agent/server";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";

interface AppData {
  replies: { id: string; subject: string; text: string; details: string };
  handoffs: { attempt: string; text: string; details: string };
}

// Use the same in-process lifetime as the example's auth and usage data.
// Kysely gets its own writer to avoid sharing a transaction with Drizzle.
function openAppDb() {
  const database = new Database(":memory:");
  database.exec(`
    CREATE TABLE replies (id TEXT PRIMARY KEY, subject TEXT NOT NULL, text TEXT NOT NULL, details TEXT NOT NULL);
    CREATE TABLE handoffs (attempt TEXT PRIMARY KEY, text TEXT NOT NULL, details TEXT NOT NULL);
  `);
  return new Kysely<AppData>({ dialect: new SqliteDialect({ database }) });
}

const state = globalThis as typeof globalThis & {
  exampleAppDb?: Kysely<AppData>;
};
export function appDb() {
  return (state.exampleAppDb ??= openAppDb());
}

export function turnLabel({
  stepCount,
  stopReasons,
  finishReason,
  stoppedBy,
}: TurnDetails) {
  const reasons = stopReasons.map((reason) => {
    switch (reason.type) {
      case "toolLimit":
        return "Search limit reached";
      case "maxToolCalls":
        return "Tool limit reached";
      case "maxSteps":
        return "Step limit reached";
      case "plugin":
        return "Reserved credits reached";
      case "agent":
        return "Agent stopped";
    }
  });
  const outcome =
    reasons.join(", ") ||
    (finishReason === "stop"
      ? "Completed"
      : (finishReason ?? stoppedBy ?? "Ended"));
  return `${stepCount} ${stepCount === 1 ? "step" : "steps"} · ${outcome}`;
}

export async function saveReply(
  subject: string,
  message: UIMessage,
  details: string,
) {
  const text = message.parts
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  await appDb()
    .insertInto("replies")
    .values({ id: message.id, subject, text, details })
    .execute();
}
