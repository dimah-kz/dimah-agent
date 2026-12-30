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
  /** Configured model and provider at admission. */
  modelId?: string;
  provider?: string;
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

interface SettlementStats {
  /** Settlements with neither an input nor an output count. */
  unreported: number;
  /** Settlements that cost more than their original reservation. */
  overHoldCount: number;
  /** Sum of the positive differences, computed per settled attempt. */
  overHoldCredits: number;
  /** Liable holds kept at expiry, excluding refunded pending holds. */
  expiredLiableCount: number;
  expiredLiableCredits: number;
}

export interface UsageSummary extends Tokens, SettlementStats {
  budgetId: string;
  counts: Record<HoldStatus, number>;
  /** Open holds only. */
  reservedCredits: number;
  settledCredits: number;
}

export interface BreakdownInput extends SummaryInput {
  /** Time buckets use the UTC admission timestamp. */
  by:
    | "agent"
    | "subjectId"
    | "source"
    | "modelId"
    | "provider"
    | "hour"
    | "day"
    | "month";
}

export interface UsageGroup extends UsageSummary {
  /** Exact admission value or the ISO start of a UTC time bucket. */
  key: string;
}

export interface UsageBreakdown {
  total: UsageSummary;
  /** Missing configured model/provider, separate from every real string key. */
  unattributed?: UsageSummary;
  /** Chronological for UTC buckets, otherwise highest settled and reserved credits first. */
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

type TimeUnit = "hour" | "day" | "month";
type Dimension = Exclude<BreakdownInput["by"], TimeUnit> | "createdAt";
function timeUnit(by?: BreakdownInput["by"]): by is TimeUnit {
  return by === "hour" || by === "day" || by === "month";
}

function bucket(value: Date | undefined, unit: TimeUnit) {
  if (!value) throw usageError("STORE_UNAVAILABLE");
  const start = new Date(value);
  start.setUTCMinutes(0, 0, 0);
  if (unit !== "hour") start.setUTCHours(0);
  if (unit === "month") start.setUTCDate(1);
  return start.toISOString();
}

export interface ReportRow extends Metrics, SettlementStats {
  key: string | null;
  count: number;
}

interface HistoryStore {
  report?(query: HistoryQuery, by?: BreakdownInput["by"]): Promise<ReportRow[]>;
  positions(
    input: HistoryQuery,
    after: Position | undefined,
    limit: number,
  ): Promise<Position[]>;
  read(ids: string[], query?: HistoryQuery): Promise<HoldSnapshot[]>;
  metrics(
    ids: string[],
    query: HistoryQuery,
    by?: Dimension,
  ): Promise<
    (Metrics &
      Pick<HoldSnapshot, "closeReason"> &
      Partial<Pick<HoldSnapshot, Dimension>>)[]
  >;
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
  { from, to, budgetId, agent, subjectId, modelId, provider }: HistoryFilters,
  status?: HoldStatus,
): HistoryQuery {
  if (budgetId !== undefined && !isUsageId(budgetId))
    throw new RangeError("Invalid budget id.");
  if (agent !== undefined && !isUsageId(agent))
    throw new RangeError("Invalid agent name.");
  if (subjectId !== undefined && !isUsageId(subjectId))
    throw new RangeError("Invalid subject id.");
  for (const value of [modelId, provider])
    if (
      value !== undefined &&
      (typeof value !== "string" ||
        !value.isWellFormed() ||
        value.includes("\0"))
    )
      throw new RangeError("Invalid history filter.");
  if (status !== undefined && !statuses.includes(status))
    throw new RangeError("Invalid hold status.");
  const start = from === undefined ? undefined : date(from);
  const end = to === undefined ? undefined : date(to);
  if (start && end && start >= end)
    throw new RangeError("Expected from before to.");
  return {
    from: start,
    to: end,
    budgetId,
    agent,
    subjectId,
    status,
    modelId,
    provider,
  };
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
    overHoldCount: 0,
    overHoldCredits: 0,
    expiredLiableCount: 0,
    expiredLiableCredits: 0,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
  };
}

function addToSummary(summary: UsageSummary, row: ReportRow) {
  summary.counts[row.status] = asNumber(summary.counts[row.status] + row.count);
  if (row.status === "settled") {
    summary.settledCredits = asNumber(
      summary.settledCredits + asNumber(row.settledCredits),
    );
    for (const field of [
      "unreported",
      "overHoldCount",
      "overHoldCredits",
      "expiredLiableCount",
      "expiredLiableCredits",
    ] as const) {
      summary[field] = asNumber(summary[field] + row[field]);
    }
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

  async function* reportRows(
    query: HistoryQuery,
    by?: BreakdownInput["by"],
  ): AsyncGenerator<ReportRow> {
    if (store.report) {
      yield* await store.report(query, by);
      return;
    }
    const dimension = timeUnit(by) ? "createdAt" : by;
    for await (const ids of batches(query, 500)) {
      for (const row of await store.metrics(ids, query, dimension)) {
        const key = !by
          ? null
          : timeUnit(by)
            ? bucket(row.createdAt, by)
            : row[by];
        if (key === undefined) throw usageError("STORE_UNAVAILABLE");
        const charged = row.settledCredits ?? 0;
        const excess = Math.max(0, charged - row.reservedCredits);
        const kept = row.status === "settled" && row.closeReason === "expired";
        yield {
          ...row,
          key,
          count: 1,
          overHoldCount: Number(excess > 0),
          overHoldCredits: excess,
          expiredLiableCount: Number(kept),
          expiredLiableCredits: kept ? charged : 0,
          unreported: Number(
            row.inputTokens === null && row.outputTokens === null,
          ),
        };
      }
    }
  }

  async function summarize(input: SummaryInput, by?: BreakdownInput["by"]) {
    const query = filters(input);
    if (query.budgetId === undefined)
      throw new RangeError("Invalid budget id.");
    const total = emptySummary(query.budgetId);
    const groups = new Map<string, UsageGroup>();
    let unattributed: UsageSummary | undefined;
    for await (const row of reportRows(query, by)) {
      addToSummary(total, row);
      if (!by) continue;
      const { key } = row;
      if (key === null && (by === "modelId" || by === "provider")) {
        unattributed ??= emptySummary(query.budgetId);
        addToSummary(unattributed, row);
        continue;
      }
      if (
        typeof key !== "string" ||
        ((by === "agent" || by === "subjectId") && !isUsageId(key)) ||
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
    return { total, groups, unattributed };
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
        query.budgetId &&
        (query.status ||
          query.agent ||
          query.subjectId ||
          query.modelId !== undefined ||
          query.provider !== undefined)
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
      if (
        !timeUnit(by) &&
        by !== "agent" &&
        by !== "subjectId" &&
        by !== "source" &&
        by !== "provider" &&
        by !== "modelId"
      )
        throw new RangeError("Invalid usage grouping.");
      const { total, groups, unattributed } = await summarize(input, by);
      return {
        total,
        ...(unattributed && { unattributed }),
        groups: [...groups.values()].sort(
          timeUnit(by)
            ? (a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
            : (a, b) =>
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
