import {
  sqliteTable,
  text,
  customType,
  integer,
  uniqueIndex,
  index,
  foreignKey,
} from "drizzle-orm/sqlite-core";
import { defineRelations } from "drizzle-orm";

const customBigInt = customType<{
  data: bigint;
  driverData: number | bigint;
}>({
  dataType() {
    return "integer";
  },
  fromDriver(value) {
    return BigInt(value);
  },
  toDriver(value) {
    return value;
  },
});

export const usageBudget = sqliteTable("dimah_agent_usage_budget", {
  id: text("id", { length: 255 }).primaryKey().notNull(),
  usedCredits: customBigInt("used_credits").notNull(),
  limitCredits: customBigInt("limit_credits").notNull(),
  openHolds: integer("open_holds").notNull().default(0),
  maxOpenHolds: integer("max_open_holds"),
});

export const usageHold = sqliteTable(
  "dimah_agent_usage_hold",
  {
    id: text("id", { length: 36 }).primaryKey().notNull(),
    subjectId: text("subject_id", { length: 255 }).notNull(),
    agent: text("agent", { length: 255 }).notNull(),
    userMessageId: text("user_message_id", { length: 255 }).notNull(),
    source: text("source", { length: 8 }).notNull().default("chat"),
    operationId: text("operation_id", { length: 255 }).notNull().default(""),
    modelId: text("model_id"),
    provider: text("provider"),
    pricingVersion: text("pricing_version", { length: 255 }),
    metadata: text("metadata"),
    trigger: text("turn_trigger", { length: 32 }).notNull(),
    status: text("status", { length: 16 }).notNull(),
    active: integer("active", { mode: "boolean" }),
    reservedCredits: customBigInt("reserved_credits").notNull(),
    budgetCount: integer("budget_count").notNull(),
    settledCredits: customBigInt("settled_credits"),
    inputTokens: customBigInt("input_tokens"),
    outputTokens: customBigInt("output_tokens"),
    cacheReadTokens: customBigInt("cache_read_tokens"),
    cacheWriteTokens: customBigInt("cache_write_tokens"),
    reasoningTokens: customBigInt("reasoning_tokens"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    liableAt: integer("liable_at", { mode: "timestamp_ms" }),
    closedAt: integer("closed_at", { mode: "timestamp_ms" }),
    closeReason: text("close_reason", { length: 16 }),
  },
  (table) => [
    uniqueIndex("dimah_agent_usage_hold_turn_uk").on(
      table.subjectId,
      table.agent,
      table.source,
      table.userMessageId,
      table.active,
    ),
    uniqueIndex("dimah_agent_usage_hold_operation_uk").on(
      table.subjectId,
      table.agent,
      table.trigger,
      table.operationId,
      table.active,
    ),
    index("dimah_agent_usage_hold_history_idx").on(table.createdAt, table.id),
    index("dimah_agent_usage_hold_status_idx").on(
      table.status,
      table.createdAt,
      table.id,
    ),
    index("dimah_agent_usage_hold_closed_idx").on(table.closedAt, table.id),
    index("dimah_agent_usage_hold_expiry_idx").on(
      table.status,
      table.expiresAt,
    ),
  ],
);

export const usageHoldBudget = sqliteTable(
  "dimah_agent_usage_hold_budget",
  {
    id: text("id", { length: 36 }).primaryKey().notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    holdId: text("hold_id", { length: 36 }).notNull(),
    budgetId: text("budget_id", { length: 255 }).notNull(),
    limitCredits: customBigInt("limit_credits").notNull(),
    maxOpenHolds: integer("max_open_holds"),
  },
  (table) => [
    foreignKey({
      columns: [table.holdId],
      foreignColumns: [usageHold.id],
      name: "dimah_agent_usage_hold_budget_hold_id_fkey",
    })
      .onUpdate("restrict")
      .onDelete("restrict"),
    foreignKey({
      columns: [table.budgetId],
      foreignColumns: [usageBudget.id],
      name: "dimah_agent_usage_hold_budget_budget_id_fkey",
    })
      .onUpdate("restrict")
      .onDelete("restrict"),
    uniqueIndex("dimah_agent_usage_hold_budget_uk").on(
      table.holdId,
      table.budgetId,
    ),
    index("dimah_agent_usage_hold_budget_by_budget_idx").on(
      table.budgetId,
      table.createdAt,
      table.holdId,
    ),
  ],
);

export const usageSettledTurn = sqliteTable(
  "dimah_agent_usage_settled_turn",
  {
    id: text("id", { length: 36 }).primaryKey().notNull(),
    subjectId: text("subject_id", { length: 255 }).notNull(),
    agent: text("agent", { length: 255 }).notNull(),
    userMessageId: text("user_message_id", { length: 255 }).notNull(),
    trigger: text("turn_trigger", { length: 32 }).notNull().default("legacy"),
    operationId: text("operation_id", { length: 255 }).notNull().default(""),
  },
  (table) => [
    uniqueIndex("dimah_agent_usage_settled_turn_uk").on(
      table.subjectId,
      table.agent,
      table.trigger,
      table.operationId,
    ),
  ],
);

export const private_dimah_agent_usage_settings = sqliteTable(
  "private_dimah_agent_usage_settings",
  {
    key: text("key", { length: 255 }).primaryKey().notNull(),
    version: text("value").notNull().default("1.2.0"),
  },
);

export const relations = defineRelations(
  {
    usageBudget,
    usageHold,
    usageHoldBudget,
    usageSettledTurn,
    private_dimah_agent_usage_settings,
  },
  (r) => ({
    usageBudget: {
      holdBudgets: r.many.usageHoldBudget({
        alias: "usageHoldBudget_usageBudget",
      }),
    },
    usageHold: {
      holdBudgets: r.many.usageHoldBudget({
        alias: "usageHoldBudget_usageHold",
      }),
    },
    usageHoldBudget: {
      hold: r.one.usageHold({
        from: r.usageHoldBudget.holdId,
        to: r.usageHold.id,
        alias: "usageHoldBudget_usageHold",
      }),
      budget: r.one.usageBudget({
        from: r.usageHoldBudget.budgetId,
        to: r.usageBudget.id,
        alias: "usageHoldBudget_usageBudget",
      }),
    },
  }),
);
