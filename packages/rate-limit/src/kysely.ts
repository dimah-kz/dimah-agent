import type { Kysely } from "kysely";
import type { RateLimitStore } from "./index";

const table = "dimah_agent_rate_limit";
type Counters = {
  [table]: {
    bucket: string;
    window_ms: number;
    reset_at_ms: number;
    used: number;
  };
};

/** Run once in an application migration. Each key and window reuses one row. */
export async function createRateLimitTable<DB>(db: Kysely<DB>) {
  await db.schema
    .createTable(table)
    .ifNotExists()
    .addColumn("bucket", "varchar(255)", (c) => c.notNull())
    .addColumn("window_ms", "integer", (c) => c.notNull())
    .addColumn("reset_at_ms", "bigint", (c) => c.notNull())
    .addColumn("used", "integer", (c) => c.notNull())
    .addPrimaryKeyConstraint("dimah_agent_rate_limit_pk", [
      "bucket",
      "window_ms",
    ])
    .execute();
}

class Blocked extends Error {
  readonly until: number;
  constructor(until: number) {
    super("Rate limit exceeded.");
    this.until = until;
  }
}

export function kyselyRateLimitStore<DB>(database: Kysely<DB>): RateLimitStore {
  // Restrict query types to the table installed by createRateLimitTable.
  const db = database as unknown as Kysely<Counters>;
  return {
    async consume(windows) {
      try {
        await db.transaction().execute(async (tx) => {
          let blocked = 0;
          for (const { key, windowMs, limit, resetAt } of windows) {
            // The conditional upsert serializes competitors on the same row.
            // An old request cannot reset a newer window after waiting for a lock.
            const row = await tx
              .insertInto(table)
              .values({
                bucket: key,
                window_ms: windowMs,
                reset_at_ms: resetAt,
                used: 1,
              })
              .onConflict((c) =>
                c
                  .columns(["bucket", "window_ms"])
                  .doUpdateSet((eb) => ({
                    reset_at_ms: resetAt,
                    used: eb
                      .case()
                      .when("dimah_agent_rate_limit.reset_at_ms", "<", resetAt)
                      .then(1)
                      .else(eb("dimah_agent_rate_limit.used", "+", 1))
                      .end(),
                  }))
                  .where((eb) =>
                    eb.or([
                      eb("dimah_agent_rate_limit.reset_at_ms", "<", resetAt),
                      eb.and([
                        eb("dimah_agent_rate_limit.reset_at_ms", "=", resetAt),
                        eb("dimah_agent_rate_limit.used", "<", limit),
                      ]),
                    ]),
                  ),
              )
              .returning("used")
              .executeTakeFirst();
            if (!row) {
              const current = await tx
                .selectFrom(table)
                .select("reset_at_ms")
                .where("bucket", "=", key)
                .where("window_ms", "=", windowMs)
                .executeTakeFirstOrThrow();
              const end = Number(current.reset_at_ms);
              if (!Number.isSafeInteger(end) || end < resetAt)
                throw new Error("Invalid rate counter.");
              blocked = Math.max(blocked, end);
            }
          }
          if (blocked) throw new Blocked(blocked);
        });
        return null;
      } catch (error) {
        if (error instanceof Blocked) return error.until;
        throw error;
      }
    },
  };
}
