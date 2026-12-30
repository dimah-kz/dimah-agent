import { dimahAgent } from "@dimah-agent/server";
import { MockLanguageModelV4 } from "ai/test";
import Database from "better-sqlite3";
import { Kysely, PostgresDialect, SqliteDialect } from "kysely";
import { Pool } from "pg";
import { it, expect, vi, expectTypeOf } from "vitest";
import { rateLimit, type RateLimitStore } from "./index";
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

const connectionString = process.env.DIMAH_AGENT_TEST_POSTGRES_URL;
it.runIf(connectionString)(
  "limits independent PostgreSQL connections",
  async () => {
    expect.hasAssertions();
    const schema = "limits_" + crypto.randomUUID().replaceAll("-", "");
    const pool = new Pool({
      connectionString,
      options: "-c search_path=" + schema,
    });
    const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
    try {
      await db.schema.createSchema(schema).execute();
      try {
        await createRateLimitTable(db);
        await checkStore(kyselyRateLimitStore(db), kyselyRateLimitStore(db));
      } finally {
        await db.schema.dropSchema(schema).cascade().execute();
      }
    } finally {
      await db.destroy();
    }
  },
);

it("shares the window across jobs and HTTP and forwards the longest Retry-After", async () => {
  const store = createMemoryRateLimitStore();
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
  function instance() {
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
  const first = instance(),
    second = instance();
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
});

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
