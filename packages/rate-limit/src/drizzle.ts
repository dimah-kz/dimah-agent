import { and, eq, lt, or, sql, type AnyRelations } from "drizzle-orm";
import {
  bigint,
  integer,
  pgTable,
  primaryKey,
  varchar,
  type PgAsyncDatabase,
  type PgQueryResultHKT,
} from "drizzle-orm/pg-core";
import { counterKey, counterStore, counterTable } from "./counters";
import type { RateLimitStore } from "./index";

/** Export from the app's Drizzle schema and run migrations before serving requests. */
export const rateLimitTable = pgTable(
  counterTable,
  {
    bucket: varchar("bucket", { length: 255 }).notNull(),
    windowMs: integer("window_ms").notNull(),
    resetAtMs: bigint("reset_at_ms", { mode: "number" }).notNull(),
    used: integer("used").notNull(),
  },
  (table) => [
    primaryKey({ name: counterKey, columns: [table.bucket, table.windowMs] }),
  ],
);

export function drizzleRateLimitStore<
  Q extends PgQueryResultHKT,
  R extends AnyRelations,
>({
  db,
  provider,
}: {
  db: PgAsyncDatabase<Q, R>;
  provider: "postgresql";
}): RateLimitStore {
  if (provider !== "postgresql")
    throw new TypeError("The Drizzle rate limit store requires PostgreSQL.");
  const table = rateLimitTable;
  return counterStore<PgAsyncDatabase<Q, R>>(
    (run) => db.transaction(run),
    async (tx, { key, windowMs, limit, resetAt }) => {
      // Only a later window can reset a counter after waiting for its lock.
      const rollover = lt(table.resetAtMs, resetAt);
      const [row] = await tx
        .insert(table)
        .values({ bucket: key, windowMs, resetAtMs: resetAt, used: 1 })
        .onConflictDoUpdate({
          target: [table.bucket, table.windowMs],
          set: {
            resetAtMs: resetAt,
            used: sql`case when ${rollover} then 1 else ${table.used} + 1 end`,
          },
          setWhere: or(
            rollover,
            and(eq(table.resetAtMs, resetAt), lt(table.used, limit)),
          ),
        })
        .returning({ used: table.used });
      if (row) return null;
      const [current] = await tx
        .select({ reset: table.resetAtMs })
        .from(table)
        .where(and(eq(table.bucket, key), eq(table.windowMs, windowMs)));
      if (!current) throw new Error("Missing rate counter.");
      return current.reset;
    },
  );
}
