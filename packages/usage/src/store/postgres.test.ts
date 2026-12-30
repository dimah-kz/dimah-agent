import { PrismaPg } from "@prisma/adapter-pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { drizzleAdapter } from "../adapters/drizzle";
import { kyselyAdapter } from "../adapters/kysely";
import { prismaAdapter } from "../adapters/prisma";
import {
  AgentUsage,
  USAGE_SCHEMA_VERSION,
  type AgentUsageClient,
} from "../fuma-db";
import { migrate } from "../migrate";
import { usageApi } from "../plugin/api";
import { importDrizzleSchema } from "../test/generated-schema";
import { preparePrisma } from "../test/prisma";
import { createFumaLedger } from "./fuma-ledger";

const connectionString = process.env.DIMAH_AGENT_TEST_POSTGRES_URL;
const provider = "postgresql";

// Each test owns a fresh schema. Never run migrations in the default schema.
async function withSchema(run: (pool: Pool, schema: string) => Promise<void>) {
  const schema = "usage_" + crypto.randomUUID().replaceAll("-", "");
  const pool = new Pool({
    connectionString,
    options: `-c search_path=${schema}`,
  });
  try {
    await pool.query(`CREATE SCHEMA "${schema}"`);
    try {
      const current = await pool.query<{ name: string }>(
        "SELECT current_schema() AS name",
      );
      expect(current.rows[0]?.name).toBe(schema);
      await run(pool, schema);
    } finally {
      await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  } finally {
    await pool.end();
  }
}

async function race(client: AgentUsageClient) {
  const ledger = createFumaLedger(client);
  const now = new Date();
  const attempt = (userMessageId: string) => ({
    holdId: crypto.randomUUID(),
    subjectId: "arya",
    agent: "support",
    userMessageId,
    operationId: userMessageId,
    trigger: "generate" as const,
    now,
    pendingTtlMs: 60_000,
    quote: { hold: 10, budgets: [{ id: "month", limit: 100 }] },
  });
  const requests = Array.from({ length: 14 }, (_, i) => attempt(String(i)));
  // Distinct operations compete for three slots while credits are plentiful.
  const secondWorker = createFumaLedger(client);
  const limited = requests.map((turn, i) => ({
    ...turn,
    subjectId: `member-${i}`,
    trigger: i % 2 ? ("generate" as const) : ("submit-message" as const),
    holdId: crypto.randomUUID(),
    quote: {
      hold: 1,
      budgets: [
        { id: "team", limit: 500, maxOpenHolds: 3 },
        { id: `member-${i}`, limit: 100, maxOpenHolds: 1 },
      ],
    },
  }));
  const admissions = await Promise.allSettled(
    limited.map((turn, i) => (i % 2 ? secondWorker : ledger).admit(turn)),
  );
  const active = limited.filter(
    (_, i) => admissions[i]?.status === "fulfilled",
  );
  expect(active).toHaveLength(3);
  for (const result of admissions) {
    if (result.status === "rejected")
      expect(result.reason).toMatchObject({ code: "TOO_MANY_OPEN_HOLDS" });
  }
  expect(await ledger.budget("team")).toMatchObject({ used: 3, openHolds: 3 });
  expect(await ledger.summary({ budgetId: "team" })).toMatchObject({
    counts: { pending: 3 },
  });
  await Promise.all(active.map((turn) => ledger.markLiable(turn, 60_000)));
  await Promise.all([
    ...active.map((turn) => ledger.settle({ ...turn, credits: 1 })),
    secondWorker.releaseExpired(new Date(Date.now() + 120_000)),
  ]);
  expect(await ledger.budget("team")).toMatchObject({ used: 3, openHolds: 0 });
  await ledger.pruneHistory({ before: new Date(Date.now() + 180_000) });

  const results = await Promise.allSettled(
    requests.map((turn) => ledger.admit(turn)),
  );
  const winners = requests.filter((_, i) => results[i]?.status === "fulfilled");
  expect(winners).toHaveLength(10);
  for (const result of results.filter((r) => r.status === "rejected")) {
    expect(result.reason).toMatchObject({ code: "QUOTA_EXCEEDED" });
  }

  await Promise.all(winners.map((turn) => ledger.markLiable(turn, 60_000)));
  // Two independent workers try to settle each reservation.
  const settlements = await Promise.all(
    [...winners, ...winners].map((turn) =>
      ledger.settle({ ...turn, credits: 3 }),
    ),
  );
  expect(
    settlements.filter((result) => result.status === "settled"),
  ).toHaveLength(10);
  expect(
    settlements.filter((result) => result.status === "already-settled"),
  ).toHaveLength(10);
  expect(await ledger.budget("month")).toMatchObject({ used: 30 });

  const duplicate = await Promise.allSettled(
    Array.from({ length: 6 }, () =>
      ledger.admit({
        ...attempt("duplicate"),
        agent: "sales",
        subjectId: "dara",
      }),
    ),
  );
  expect(duplicate.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  for (const result of duplicate.filter((r) => r.status === "rejected")) {
    expect(result.reason).toMatchObject({ code: "TURN_IN_PROGRESS" });
  }
  const cutoff = new Date(Date.now() + 120_000);
  const counts = await Promise.all([
    ledger.releaseExpired(cutoff),
    ledger.releaseExpired(cutoff),
  ]);
  expect(counts[0].released + counts[1].released).toBe(1);
  expect(await ledger.summary({ budgetId: "month" })).toMatchObject({
    settledCredits: 30,
    counts: { released: 1, settled: 10 },
  });
  expect(
    await ledger.breakdown({ budgetId: "month", by: "agent" }),
  ).toMatchObject({
    total: { settledCredits: 30, counts: { released: 1, settled: 10 } },
    groups: [
      { key: "support", settledCredits: 30, counts: { settled: 10 } },
      { key: "sales", settledCredits: 0, counts: { released: 1 } },
    ],
  });
  const scope = { budgetId: "month", agent: "support", subjectId: "arya" };
  const day = now.toISOString().slice(0, 10);
  const daily = await ledger.breakdown({
    ...scope,
    by: "day",
    from: new Date(now.getTime() - 1),
    to: cutoff,
  });
  expect(daily.groups[0]?.key).toBe(day + "T00:00:00.000Z");
  expect(daily.total.settledCredits).toBe(30);
  expect(await ledger.summary(scope)).toMatchObject({
    settledCredits: 30,
    counts: { released: 0, settled: 10 },
  });
  expect(
    (await ledger.listHolds({ ...scope, status: "released" })).holds,
  ).toEqual([]);
  const first = await ledger.listHolds({
    ...scope,
    status: "settled",
    limit: 5,
  });
  expect(first.nextCursor).toBeTruthy();
  const next = await ledger.listHolds({
    ...scope,
    status: "settled",
    limit: 5,
    cursor: first.nextCursor ?? "",
  });
  expect(next.nextCursor).toBeNull();
  expect(
    new Set([...first.holds, ...next.holds].map((row) => row.id)).size,
  ).toBe(10);
  const before = new Date(cutoff.getTime() + 1);
  const [pruned, concurrent] = await Promise.all([
    ledger.pruneHistory({ before }),
    ledger.pruneHistory({ before }),
    ...winners.map((turn) =>
      expect(ledger.admit(attempt(turn.userMessageId))).rejects.toMatchObject({
        code: "TURN_SETTLED",
      }),
    ),
    ...winners.map((turn) =>
      expect(ledger.getOperation(turn)).resolves.toMatchObject({
        status: "settled",
        attemptId: turn.holdId,
      }),
    ),
  ]);
  expect(pruned.pruned + concurrent.pruned).toBe(11);
  expect((await ledger.listHolds()).holds).toEqual([]);
  for (const turn of winners) {
    await expect(
      ledger.admit(attempt(turn.userMessageId)),
    ).rejects.toMatchObject({ code: "TURN_SETTLED" });
  }
  expect(await ledger.budget("month")).toMatchObject({ used: 30 });

  await raceExpiry(client);
}

async function raceExpiry(client: AgentUsageClient) {
  const ledger = createFumaLedger(client);
  const secondWorker = createFumaLedger(client);
  const api = usageApi(ledger);
  const id = crypto.randomUUID();
  const turn = {
    holdId: id,
    subjectId: "arya",
    agent: "support",
    userMessageId: "recovery",
    operationId: "recovery",
    trigger: "generate" as const,
    now: new Date(),
    pendingTtlMs: 60_000,
    quote: { hold: 10, budgets: [{ id: "recovery", limit: 100 }] },
  };
  const cutoff = new Date(Date.now() + 120_000);
  const until = new Date(+cutoff + 60_000);
  await ledger.admit(turn);
  await ledger.markLiable(turn, 1_000);
  const [deferral, sweep] = await Promise.all([
    api.deferExpiry({ id, until }),
    secondWorker.releaseExpired(cutoff, 1),
  ]);
  if (sweep.kept) {
    expect(deferral.status).toBe("expired");
  } else {
    expect(deferral.status).toBe("deferred");
    expect(await api.getHold({ id })).toMatchObject({
      status: "liable",
      expiresAt: until,
    });
  }
  const [recovery, finalSweep] = await Promise.all([
    api.recoverSettlement({ id, credits: 3 }),
    secondWorker.releaseExpired(until, 1),
  ]);
  const expired = sweep.kept + finalSweep.kept;
  expect(expired).toBeLessThanOrEqual(1);
  expect(recovery.status).toBe(expired ? "expired" : "settled");
  expect(await ledger.budget("recovery")).toMatchObject({
    used: expired ? 10 : 3,
    openHolds: 0,
  });

  const other = {
    ...turn,
    holdId: crypto.randomUUID(),
    userMessageId: "other",
    operationId: "other",
  };
  await ledger.admit(other);
  await ledger.markLiable(other, 1_000);
  await Promise.all([
    ledger.deferExpiry(other.holdId, until),
    secondWorker.deferExpiry(other.holdId, cutoff),
  ]);
  expect(await api.getHold({ id: other.holdId })).toMatchObject({
    expiresAt: until,
  });
  const [charge, cleanup] = await Promise.all([
    api.recoverSettlement({ id: other.holdId, credits: 3 }),
    secondWorker.releaseExpired(cutoff, 1),
  ]);
  expect(charge.status).toBe("settled");
  expect(cleanup.kept).toBe(0);
  expect(await ledger.budget("recovery")).toMatchObject({
    used: expired ? 13 : 6,
    openHolds: 0,
  });
}

describe.runIf(connectionString)("PostgreSQL connection pool", () => {
  it.each(["kysely", "drizzle"])(
    "serializes reservations through %s",
    async (adapter) => {
      expect.hasAssertions();
      await withSchema(async (pool) => {
        const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
        const client = AgentUsage.client(kyselyAdapter({ db, provider }));
        await migrate(client);
        if (adapter === "kysely") return race(client);
        const { relations } = await importDrizzleSchema(provider);
        const orm = drizzle({ client: pool, relations });
        await race(AgentUsage.client(drizzleAdapter({ db: orm, provider })));
      });
    },
  );

  let prepared: ReturnType<typeof preparePrisma> | undefined;
  it("reads only the client schema when the pool defaults to a different tenant", async () => {
    expect.hasAssertions();
    const { prisma: module, sql } = await (prepared ??=
      preparePrisma(provider));
    await withSchema(async (pool, other) => {
      await pool.query(sql.replaceAll('"public"', `"${other}"`));
      await withSchema(async (tenantPool, schema) => {
        await tenantPool.query(sql.replaceAll('"public"', `"${schema}"`));
        await tenantPool.query(
          "INSERT INTO private_dimah_agent_usage_settings VALUES ('version', $1)",
          [USAGE_SCHEMA_VERSION],
        );
        const db = new Kysely({
          dialect: new PostgresDialect({ pool }),
        }).withSchema(schema);
        const scoped = createFumaLedger(
          AgentUsage.client(kyselyAdapter({ db, provider })),
        );
        const budgetId = "month";
        const turn = {
          holdId: "one",
          subjectId: "arya",
          agent: "support",
          userMessageId: "one",
          operationId: "one",
          trigger: "generate" as const,
          now: new Date(),
          pendingTtlMs: 60_000,
          quote: { hold: 7, budgets: [{ id: budgetId, limit: 20 }] },
        };
        await scoped.admit(turn);
        expect(await scoped.summary({ budgetId })).toMatchObject({
          reservedCredits: 7,
        });
        const { relations } = await importDrizzleSchema(provider, schema);
        const orm = drizzle({ client: pool, relations });
        const drizzleLedger = createFumaLedger(
          AgentUsage.client(drizzleAdapter({ db: orm, provider })),
        );
        expect(await drizzleLedger.summary({ budgetId })).toMatchObject({
          reservedCredits: 7,
        });
        await scoped.markLiable(turn, 60_000);
        await scoped.settle({ ...turn, credits: 10, inputTokens: 1 });
        const expired = {
          ...turn,
          holdId: "two",
          userMessageId: "two",
          operationId: "two",
        };
        await scoped.admit(expired);
        await scoped.markLiable(expired, 60_000);
        await scoped.releaseExpired(new Date(Date.now() + 120_000));
        const report = await scoped.breakdown({ budgetId, by: "agent" });
        expect(report.groups).toMatchObject([
          {
            key: "support",
            settledCredits: 17,
            overHoldCount: 1,
            overHoldCredits: 3,
            expiredLiableCount: 1,
            expiredLiableCredits: 7,
          },
        ]);
        expect(
          await drizzleLedger.breakdown({ budgetId, by: "agent" }),
        ).toEqual(report);
        const prisma = new module.PrismaClient({
          adapter: new PrismaPg(pool, { schema }),
        });
        try {
          for (const reportSchema of [undefined, schema]) {
            const client = AgentUsage.client(
              prismaAdapter({ prisma, provider, reportSchema }),
            );
            const ledger = createFumaLedger(client);
            expect(await ledger.breakdown({ budgetId, by: "agent" })).toEqual(
              report,
            );
          }
        } finally {
          await prisma.$disconnect();
        }
      });
    });
  });

  it("serializes reservations through Prisma with generated PostgreSQL DDL", async () => {
    expect.hasAssertions();
    const { prisma: module, sql } = await (prepared ??=
      preparePrisma(provider));
    await withSchema(async (pool, schema) => {
      await pool.query(sql.replaceAll('"public"', `"${schema}"`));
      const prisma = new module.PrismaClient({
        adapter: new PrismaPg(pool, { schema }),
      });
      try {
        const client = AgentUsage.client(
          prismaAdapter({ prisma, provider, reportSchema: schema }),
        );
        await race(client);
        await pool.query(
          "INSERT INTO private_dimah_agent_usage_settings VALUES ('version', '1.0.0')",
        );
        await expect(
          createFumaLedger(client).budget("month"),
        ).rejects.toMatchObject({
          code: "STORE_UNAVAILABLE",
        });
      } finally {
        await prisma.$disconnect();
      }
    });
  });
});
