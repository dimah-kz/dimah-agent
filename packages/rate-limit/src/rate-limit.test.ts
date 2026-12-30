import { dimahAgent } from "@dimah-agent/server";
import { MockLanguageModelV4 } from "ai/test";
import Database from "better-sqlite3";
import {
  generateDrizzleJson,
  generateMigration,
} from "drizzle-kit/api-postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Kysely, PostgresDialect, SqliteDialect } from "kysely";
import { Pool } from "pg";
import { it, expect, vi, expectTypeOf } from "vitest";
import { rateLimit, type RateLimitStore } from "./index";
import { drizzleRateLimitStore, rateLimitTable } from "./drizzle";
import { createRateLimitTable, kyselyRateLimitStore } from "./kysely";
import { createMemoryRateLimitStore } from "./testing";

const subject = { id: "arya", team: "main" };
const job = {
  subject,
  agent: "support" as const,
  prompt: "hello",
  idempotencyKey: "job",
};
const rule = { key: "team", windowMs: 60_000, limit: 1 };
const window = { ...rule, resetAt: 60_000 };

async function checkStore(store: RateLimitStore, other: RateLimitStore) {
  const personal = { ...window, key: "a" };
  expect(await store.consume([window])).toBeNull();
  expect(await other.consume([personal, window])).toBe(60_000);
  expect(await store.consume([personal])).toBeNull();
  const next = { ...window, resetAt: 120_000 };
  expect(await other.consume([next])).toBeNull();
  expect(await store.consume([window])).toBe(120_000);
  expect(await other.consume([personal, next])).toBe(120_000);
  const burst = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      (i % 2 ? store : other).consume([{ ...window, key: "burst", limit: 3 }]),
    ),
  );
  expect(burst.filter((value) => value === null)).toHaveLength(3);
  expect(burst.filter((value) => value === 60_000)).toHaveLength(9);
  // The key alone cannot identify a counter. Use real bigint-sized timestamps.
  const resetAt = 1_800_000_000_000;
  const long = { ...window, key: "shared", resetAt };
  const short = { ...long, windowMs: 1_000 };
  expect(await store.consume([short, long])).toBeNull();
  expect(await other.consume([short])).toBe(resetAt);
  const rollover = { ...short, resetAt: resetAt + 1_000 };
  expect(await other.consume([rollover, long])).toBe(resetAt);
  expect(await store.consume([rollover])).toBeNull();
  expect(await other.consume([short, long])).toBe(rollover.resetAt);
}

it("rolls back every rule on denial, handles rollover and rejects stale windows", async () => {
  expect.hasAssertions();
  const store = createMemoryRateLimitStore();
  await checkStore(store, store);
});

it("serializes SQLite writers across instances and rolls back denied windows", async () => {
  expect.hasAssertions();
  const db = new Kysely({
    dialect: new SqliteDialect({ database: new Database(":memory:") }),
  });
  try {
    await createRateLimitTable(db);
    await createRateLimitTable(db);
    await checkStore(kyselyRateLimitStore(db), kyselyRateLimitStore(db));
  } finally {
    await db.destroy();
  }
});

async function migration() {
  const before = await generateDrizzleJson({});
  const after = await generateDrizzleJson({ rateLimitTable });
  return generateMigration(before, after);
}

it("exports a Drizzle Kit schema matching the existing counter table", async () => {
  const sql = (await migration()).join("\n");
  expect(sql).toContain('CREATE TABLE "dimah_agent_rate_limit"');
  expect(sql).toContain('"bucket" varchar(255)');
  expect(sql).toContain('"window_ms" integer');
  expect(sql).toContain('"reset_at_ms" bigint NOT NULL');
  expect(sql).toContain('"used" integer NOT NULL');
  expect(sql).toContain(
    'CONSTRAINT "dimah_agent_rate_limit_pk" PRIMARY KEY("bucket","window_ms")',
  );
});

const connectionString = process.env.DIMAH_AGENT_TEST_POSTGRES_URL;
it.runIf(connectionString).each(["kysely", "drizzle", "mixed"])(
  "shares PostgreSQL counters across connections with %s stores",
  async (adapter) => {
    expect.hasAssertions();
    const schema = "limits_" + crypto.randomUUID().replaceAll("-", "");
    const pool = new Pool({
      connectionString,
      options: "-c search_path=" + schema,
    });
    const drizzleStore = () =>
      drizzleRateLimitStore({
        db: drizzle({ client: pool }),
        provider: "postgresql",
      });
    const db =
      adapter === "drizzle"
        ? undefined
        : new Kysely({ dialect: new PostgresDialect({ pool }) });
    const store = db ? kyselyRateLimitStore(db) : drizzleStore();
    const other =
      db && adapter === "kysely" ? kyselyRateLimitStore(db) : drizzleStore();
    try {
      await pool.query(`CREATE SCHEMA "${schema}"`);
      try {
        // The adapter must never install missing tables during admission.
        await expect(store.consume([window])).rejects.toThrow();
        if (db) {
          await createRateLimitTable(db);
        } else {
          for (const statement of await migration())
            await pool.query(statement);
        }
        await checkStore(store, other);
        await checkRetryDelay(store, other);
      } finally {
        await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
      }
    } finally {
      if (db) await db.destroy();
      else await pool.end();
    }
  },
);

it("shares the window across jobs and HTTP and forwards the longest Retry-After", async () => {
  expect.hasAssertions();
  await checkRetryDelay(createMemoryRateLimitStore());
});

async function checkRetryDelay(
  firstStore: RateLimitStore,
  secondStore = firstStore,
) {
  const connect = vi.fn(() => ({ tools: {} }));
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "ok" }],
      warnings: [],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      },
    }),
  });
  function instance(store: RateLimitStore) {
    return dimahAgent({
      agents: { support: { model, connect } },
      resolveSubject: () => subject,
      plugins: (_config) => [
        rateLimit({
          store,
          rules: ({ subject }) => {
            expectTypeOf(subject.team).toBeString();
            return [
              { ...rule, key: subject.team },
              { ...rule, windowMs: 1000, key: subject.id },
            ];
          },
        }),
      ],
    });
  }
  const first = instance(firstStore),
    second = instance(secondStore);
  const now = vi.spyOn(Date, "now").mockReturnValue(60_050);
  await first.api.generate(job);
  await expect(
    second.api.generate({ ...job, idempotencyKey: "other" }),
  ).rejects.toMatchObject({
    code: "RATE_LIMITED",
    retryAfterSeconds: 60,
    retryable: true,
  });
  const response = await second.handler(
    new Request("https://app.test/api/agent/support", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        messages: [
          { id: "a", role: "user", parts: [{ type: "text", text: "hello" }] },
        ],
      }),
    }),
  );
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("60");
  expect(await response.json()).toMatchObject({
    code: "RATE_LIMITED",
    retryAfterSeconds: 60,
  });
  expect(connect).toHaveBeenCalledTimes(1);
  now.mockReturnValue(120_000);
  await expect(second.api.generate(job)).resolves.toMatchObject({ text: "ok" });
  expect(connect).toHaveBeenCalledTimes(2);
}

it("denies missing, invalid and duplicate rules and fails closed on store errors", async () => {
  const connect = vi.fn(() => ({ tools: {} }));
  const consume = vi
    .fn()
    .mockRejectedValueOnce(new Error("private"))
    .mockResolvedValue(undefined);
  function run(rules: (typeof rule)[]) {
    return dimahAgent({
      agents: { support: { model: "model", connect } },
      resolveSubject: () => subject,
      plugins: [rateLimit({ store: { consume }, rules: () => rules })],
    }).api.generate(job);
  }
  for (const invalid of [
    [],
    [rule, rule],
    [{ ...rule, key: " " }],
    [{ ...rule, limit: -1 }],
    [{ ...rule, windowMs: 1.2 }],
  ]) {
    await expect(run(invalid)).rejects.toMatchObject({
      code: "CONFIGURATION_ERROR",
    });
  }
  expect(consume).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++)
    await expect(run([rule])).rejects.toMatchObject({
      code: "RATE_LIMIT_STORE_UNAVAILABLE",
      status: 503,
      retryable: true,
    });
  expect(connect).not.toHaveBeenCalled();
});
