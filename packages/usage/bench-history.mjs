// Run after building the workspace packages. No provider or external database.
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { AgentUsage, migrate, usage } from "@dimah-agent/usage";
import { kyselyAdapter } from "@dimah-agent/usage/adapters/kysely";

const size = Number(process.argv[2] ?? 50000);
assert(Number.isSafeInteger(size) && size > 0);
const sqlite = new Database(":memory:");
let queries = 0;
const db = new Kysely({
  dialect: new SqliteDialect({ database: sqlite }),
  log(event) {
    if (event.level === "query") queries++;
  },
});
try {
  const client = AgentUsage.client(kyselyAdapter({ db, provider: "sqlite" }));
  await migrate(client);
  const { api } = usage({
    client,
    canReadBudget: () => false,
    quote() {
      throw new Error("Read-only benchmark");
    },
    toCredits: () => 1,
  });
  sqlite.exec(`
    INSERT INTO dimah_agent_usage_budget (id, used_credits, limit_credits) VALUES ('team', ${size}, ${size});
    WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i < ${size})
    INSERT INTO dimah_agent_usage_hold
      (id, subject_id, agent, user_message_id, operation_id, turn_trigger, status,
       reserved_credits, budget_count, settled_credits, input_tokens, created_at, expires_at, closed_at)
    SELECT i, 'u' || i % 100, 'a' || i % 5, i, i, 'submit-message', 'settled',
      5, 1, 1, 2, 1700000000000 + i, 1700000100000 + i, 1700000000010 + i FROM seq;
    INSERT INTO dimah_agent_usage_hold_budget (id, created_at, hold_id, budget_id, limit_credits)
    SELECT id, created_at, id, 'team', ${size} FROM dimah_agent_usage_hold;
  `);
  const scope = { budgetId: "team" };
  for (const [name, run] of [
    ["summary", () => api.summary(scope)],
    [
      "breakdown",
      async () => (await api.breakdown({ ...scope, by: "subjectId" })).total,
    ],
  ]) {
    await run();
    const times = [];
    for (let i = 0; i < 5; i++) {
      queries = 0;
      const start = performance.now();
      const total = await run();
      times.push(performance.now() - start);
      assert.equal(total.settledCredits, size);
      assert.equal(total.inputTokens, size * 2);
    }
    const median = times.sort((a, b) => a - b)[2];
    console.log(
      `${name} (${size} holds): ${median.toFixed(1)} ms median, ${queries} queries`,
    );
  }
} finally {
  await db.destroy();
}
