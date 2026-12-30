// Frozen schema for databases created before per-budget concurrency limits.
import {
  column,
  idColumn,
  schema,
  table,
  type RelationsMap,
} from "fumadb/schema";

const usageBudget = table("dimah_agent_usage_budget", {
  id: idColumn("id", "varchar(255)"),
  usedCredits: column("used_credits", "bigint"),
  limitCredits: column("limit_credits", "bigint"),
});

const usageHold = table("dimah_agent_usage_hold", {
  id: idColumn("id", "varchar(36)"),
  subjectId: column("subject_id", "varchar(255)"),
  agent: column("agent", "varchar(255)"),
  userMessageId: column("user_message_id", "varchar(255)"),
  source: column("source", "varchar(8)").defaultTo("chat"),
  operationId: column("operation_id", "varchar(255)").defaultTo(""),
  modelId: column("model_id", "string").nullable(),
  provider: column("provider", "string").nullable(),
  pricingVersion: column("pricing_version", "varchar(255)").nullable(),
  metadata: column("metadata", "string").nullable(),
  trigger: column("turn_trigger", "varchar(32)"),
  status: column("status", "varchar(16)"),
  // TRUE owns the turn. PostgreSQL and SQLite allow multiple NULLs for
  // closed attempts, so closing the hold also releases its unique key.
  active: column("active", "bool").nullable(),
  reservedCredits: column("reserved_credits", "bigint"),
  budgetCount: column("budget_count", "integer"),
  settledCredits: column("settled_credits", "bigint").nullable(),
  inputTokens: column("input_tokens", "bigint").nullable(),
  outputTokens: column("output_tokens", "bigint").nullable(),
  cacheReadTokens: column("cache_read_tokens", "bigint").nullable(),
  cacheWriteTokens: column("cache_write_tokens", "bigint").nullable(),
  reasoningTokens: column("reasoning_tokens", "bigint").nullable(),
  createdAt: column("created_at", "timestamp"),
  expiresAt: column("expires_at", "timestamp"),
  liableAt: column("liable_at", "timestamp").nullable(),
  closedAt: column("closed_at", "timestamp").nullable(),
  closeReason: column("close_reason", "varchar(16)").nullable(),
})
  .unique("dimah_agent_usage_hold_turn_uk", [
    "subjectId",
    "agent",
    "source",
    "userMessageId",
    "active",
  ])
  .unique("dimah_agent_usage_hold_operation_uk", [
    "subjectId",
    "agent",
    "trigger",
    "operationId",
    "active",
  ])
  .index("dimah_agent_usage_hold_history_idx", ["createdAt", "id"])
  .index("dimah_agent_usage_hold_status_idx", ["status", "createdAt", "id"])
  .index("dimah_agent_usage_hold_closed_idx", ["closedAt", "id"])
  .index("dimah_agent_usage_hold_expiry_idx", ["status", "expiresAt"]);

// Each linked budget covers the same hold. Capture the limit at admission
// because a subsequent quote can change the budget's current limit.
const usageHoldBudget = table("dimah_agent_usage_hold_budget", {
  id: idColumn("id", "varchar(36)").defaultTo$("auto"),
  createdAt: column("created_at", "timestamp"),
  holdId: column("hold_id", "varchar(36)"),
  budgetId: column("budget_id", "varchar(255)"),
  limitCredits: column("limit_credits", "bigint"),
})
  .unique("dimah_agent_usage_hold_budget_uk", ["holdId", "budgetId"])
  .index("dimah_agent_usage_hold_budget_by_budget_idx", [
    "budgetId",
    "createdAt",
    "holdId",
  ]);

// One durable replay guard per distinct settled turn after history pruning.
const usageSettledTurn = table("dimah_agent_usage_settled_turn", {
  id: idColumn("id", "varchar(36)"),
  subjectId: column("subject_id", "varchar(255)"),
  agent: column("agent", "varchar(255)"),
  userMessageId: column("user_message_id", "varchar(255)"),
  // A compact 1.0 key has no source. It must still protect either caller.
  trigger: column("turn_trigger", "varchar(32)").defaultTo("legacy"),
  operationId: column("operation_id", "varchar(255)").defaultTo(""),
}).unique("dimah_agent_usage_settled_turn_uk", [
  "subjectId",
  "agent",
  "trigger",
  "operationId",
]);

const version = "1.1.0";
const tables = { usageBudget, usageHold, usageHoldBudget, usageSettledTurn };
const relations = {
  usageBudget: (r) => ({ holdBudgets: r.many("usageHoldBudget") }),
  usageHold: (r) => ({ holdBudgets: r.many("usageHoldBudget") }),
  usageHoldBudget: (r) => ({
    hold: r.one("usageHold", ["holdId", "id"]).foreignKey({
      name: "dimah_agent_usage_hold_budget_hold_id_fkey",
    }),
    budget: r.one("usageBudget", ["budgetId", "id"]).foreignKey({
      name: "dimah_agent_usage_hold_budget_budget_id_fkey",
    }),
  }),
} satisfies RelationsMap<typeof tables>;

// Keep the recursive relation types in the published declarations. Expanding
// them during declaration emit loses the type of the inverse relation.
type UsageSchema = ReturnType<
  typeof schema<typeof version, typeof tables, typeof relations>
>;
export const usageSchemaV1_1: UsageSchema = schema({
  version,
  tables,
  relations,
  async up(ctx) {
    // Populate existing rows before creating the new unique indexes.
    const operations = await ctx.auto();
    const before = operations.filter(
      (op) => op.type !== "add-unique-constraint",
    );
    const indexes = operations.filter(
      (op) => op.type === "add-unique-constraint",
    );
    return [
      ...before,
      {
        type: "custom",
        sql: `UPDATE dimah_agent_usage_hold SET operation_id = user_message_id, source = CASE WHEN turn_trigger = 'generate' THEN 'job' ELSE 'chat' END WHERE operation_id = ''`,
      },
      {
        type: "custom",
        sql: `UPDATE dimah_agent_usage_settled_turn SET operation_id = user_message_id WHERE operation_id = ''`,
      },
      ...indexes,
    ];
  },
});
