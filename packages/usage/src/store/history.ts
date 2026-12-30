import type { TurnTrigger } from "@dimah-agent/server";
import { isUsageId } from "../schema/identifiers";
import { asNumber, usageError } from "./credits";
import type { BudgetQuote, UsageMetadata } from "./ledger";

const statuses = ["pending", "liable", "settled", "released"] as const;
export type HoldStatus = (typeof statuses)[number];

export const tokenFields = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "reasoningTokens",
] as const;
type Tokens = Record<(typeof tokenFields)[number], number | null>;

interface Position {
  id: string;
  createdAt: Date;
}

interface Metrics extends Tokens {
  status: HoldStatus;
  reservedCredits: number;
  settledCredits: number | null;
}

export interface HoldSnapshot extends Position, Metrics {
  subjectId: string;
  agent: string;
  userMessageId: string;
  operationId: string;
  source: "job" | "chat";
  trigger: TurnTrigger;
  modelId: string | null;
  provider: string | null;
  pricingVersion: string | null;
  metadata: UsageMetadata | null;
  budgets: readonly BudgetQuote[];
  expiresAt: Date;
  liableAt: Date | null;
  closedAt: Date | null;
  closeReason: "usage" | "release" | "expired" | null;
}

interface HistoryFilters {
  budgetId?: string;
  /** Exact agent name recorded at admission. */
  agent?: string;
  /** Exact subject ID recorded at admission. */
  subjectId?: string;
  /** Inclusive admission time. */
  from?: Date;
  /** Exclusive admission time. */
  to?: Date;
}

export interface ListHoldsInput extends HistoryFilters {
  status?: HoldStatus;
  limit?: number;
  cursor?: string;
}

export interface HoldPage {
  holds: HoldSnapshot[];
  nextCursor: string | null;
}

export interface SummaryInput extends HistoryFilters {
  budgetId: string;
}

export interface UsageSummary extends Tokens {
  budgetId: string;
  counts: Record<HoldStatus, number>;
  /** Open holds only. */
  reservedCredits: number;
  settledCredits: number;
  /** Settlements with neither an input nor an output count. */
  unreported: number;
}

export interface BreakdownInput extends SummaryInput {
  /** Group retained attempts by agent, subject ID, or chat versus job. */
  by: "agent" | "subjectId" | "source";
}

export interface UsageGroup extends UsageSummary {
  /** Exact value of the requested field at admission. */
  key: string;
}

export interface UsageBreakdown {
  total: UsageSummary;
  /** Highest settled credits first, then highest reserved credits, then key. */
  groups: UsageGroup[];
}

export interface PruneHistoryInput {
  /** Exclusive close time. Open holds and budget balances are never pruned. */
  before: Date;
  limit?: number;
}

export interface HistoryApi {
  getHold(input: { id: string }): Promise<HoldSnapshot | null>;
  listHolds(input?: ListHoldsInput): Promise<HoldPage>;
  summary(input: SummaryInput): Promise<UsageSummary>;
  breakdown(input: BreakdownInput): Promise<UsageBreakdown>;
  pruneHistory(input: PruneHistoryInput): Promise<{ pruned: number }>;
}

export type HistoryQuery = Omit<ListHoldsInput, "limit" | "cursor">;

interface HistoryStore {
  positions(
    input: HistoryQuery,
    after: Position | undefined,
    limit: number,
  ): Promise<Position[]>;
  read(ids: string[], query?: HistoryQuery): Promise<HoldSnapshot[]>;
  metrics(
    ids: string[],
    query: HistoryQuery,
    by?: BreakdownInput["by"],
  ): Promise<(Metrics & Partial<Record<BreakdownInput["by"], string>>)[]>;
  prune(before: Date, limit: number): Promise<number>;
}

function validId(id: unknown): id is string {
  return isUsageId(id) && id.length <= 36;
}

function date(input: Date): Date {
  if (!(input instanceof Date) || !Number.isFinite(input.getTime()))
    throw new RangeError("Invalid history date.");
  return new Date(input);
}

function filters(
  { from, to, budgetId, agent, subjectId }: HistoryFilters,
  status?: HoldStatus,
): HistoryQuery {
  if (budgetId !== undefined && !isUsageId(budgetId))
    throw new RangeError("Invalid budget id.");
  if (agent !== undefined && !isUsageId(agent))
    throw new RangeError("Invalid agent name.");
  if (subjectId !== undefined && !isUsageId(subjectId))
    throw new RangeError("Invalid subject id.");
  if (status !== undefined && !statuses.includes(status))
    throw new RangeError("Invalid hold status.");
  const start = from === undefined ? undefined : date(from);
  const end = to === undefined ? undefined : date(to);
  if (start && end && start >= end)
    throw new RangeError("Expected from before to.");
  return { from: start, to: end, budgetId, agent, subjectId, status };
}

function batchSize(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 100)
    throw new RangeError("Limit must be between 1 and 100.");
  return value;
}

function cursor({ id, createdAt }: Position) {
  return Buffer.from(JSON.stringify([createdAt.getTime(), id])).toString(
    "base64url",
  );
}

function position(value: string): Position {
  if (typeof value === "string" && value.length <= 512) {
    try {
      const pair: unknown = JSON.parse(
        Buffer.from(value, "base64url").toString(),
      );
      if (
        Array.isArray(pair) &&
        Number.isSafeInteger(pair[0]) &&
        validId(pair[1])
      ) {
        const result = { id: pair[1], createdAt: date(new Date(pair[0])) };
        if (cursor(result) === value) return result;
      }
    } catch {
      /* malformed cursor */
    }
  }
  throw new RangeError("Invalid hold cursor.");
}

function emptySummary(budgetId: string): UsageSummary {
  return {
    budgetId,
    counts: { pending: 0, liable: 0, settled: 0, released: 0 },
    reservedCredits: 0,
    settledCredits: 0,
    unreported: 0,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
  };
}

function addToSummary(summary: UsageSummary, row: Metrics) {
  summary.counts[row.status]++;
  if (row.status === "settled") {
    summary.settledCredits = asNumber(
      summary.settledCredits + asNumber(row.settledCredits),
    );
    if (row.inputTokens === null && row.outputTokens === null)
      summary.unreported++;
    for (const field of tokenFields) {
      if (row[field] !== null)
        summary[field] = asNumber((summary[field] ?? 0) + row[field]);
    }
  } else if (row.status !== "released") {
    summary.reservedCredits = asNumber(
      summary.reservedCredits + row.reservedCredits,
    );
  }
}

export function historyApi(store: HistoryStore): HistoryApi {
  // Advance by the last candidate even when the hold filters exclude
  // every row in a batch of budget links.
  async function* batches(query: HistoryQuery, size: number, after?: Position) {
    for (;;) {
      const keys = await store.positions(query, after, size);
      if (!keys.length) return;
      yield keys.map(({ id }) => id);
      if (keys.length < size) return;
      after = keys.at(-1);
    }
  }

  async function summarize(input: SummaryInput, by?: BreakdownInput["by"]) {
    const query = filters(input);
    if (query.budgetId === undefined)
      throw new RangeError("Invalid budget id.");
    const total = emptySummary(query.budgetId);
    const groups = new Map<string, UsageGroup>();
    // Both totals must reflect the same rows even if a hold closes mid-scan.
    for await (const ids of batches(query, 100)) {
      for (const row of await store.metrics(ids, query, by)) {
        addToSummary(total, row);
        if (!by) continue;
        const key = row[by];
        if (
          !isUsageId(key) ||
          (by === "source" && key !== "chat" && key !== "job")
        )
          throw usageError("STORE_UNAVAILABLE");
        let group = groups.get(key);
        if (!group) {
          group = { key, ...emptySummary(query.budgetId) };
          groups.set(key, group);
        }
        addToSummary(group, row);
      }
    }
    return { total, groups };
  }

  return {
    async getHold({ id }) {
      if (!validId(id)) throw new RangeError("Invalid hold id.");
      return (await store.read([id]))[0] ?? null;
    },

    async listHolds(input = {}) {
      const query = filters(input, input.status);
      const limit = batchSize(input.limit ?? 50);
      const after =
        input.cursor === undefined ? undefined : position(input.cursor);
      const holds: HoldSnapshot[] = [];
      const size =
        query.budgetId && (query.status || query.agent || query.subjectId)
          ? 100
          : limit + 1;
      for await (const ids of batches(query, size, after)) {
        const rows = await store.read(ids, query);
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const id of ids) {
          const hold = byId.get(id);
          if (
            !hold ||
            (query.budgetId &&
              !hold.budgets.some(({ id }) => id === query.budgetId))
          )
            continue;
          // Resume after the last returned hold, never the lookahead row.
          const last = holds.at(-1);
          if (last && holds.length === limit)
            return { holds, nextCursor: cursor(last) };
          holds.push(hold);
        }
      }
      return { holds, nextCursor: null };
    },

    async summary(input) {
      return (await summarize(input)).total;
    },

    async breakdown(input) {
      const { by } = input;
      if (by !== "agent" && by !== "subjectId" && by !== "source")
        throw new RangeError("Invalid usage grouping.");
      const { total, groups } = await summarize(input, by);
      return {
        total,
        groups: [...groups.values()].sort(
          (a, b) =>
            b.settledCredits - a.settledCredits ||
            b.reservedCredits - a.reservedCredits ||
            (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
        ),
      };
    },

    async pruneHistory({ before, limit = 100 }) {
      return { pruned: await store.prune(date(before), batchSize(limit)) };
    },
  };
}
