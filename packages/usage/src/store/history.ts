import type { TurnTrigger } from "@dimah-agent/server";
import { isUsageId } from "../schema/identifiers";
import { asNumber } from "./credits";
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

interface Window {
  /** Inclusive admission time. */
  from?: Date;
  /** Exclusive admission time. */
  to?: Date;
}

export interface ListHoldsInput extends Window {
  budgetId?: string;
  status?: HoldStatus;
  limit?: number;
  cursor?: string;
}

export interface HoldPage {
  holds: HoldSnapshot[];
  nextCursor: string | null;
}

export interface SummaryInput extends Window {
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

export interface PruneHistoryInput {
  /** Exclusive close time. Open holds and budget balances are never pruned. */
  before: Date;
  limit?: number;
}

export interface HistoryApi {
  getHold(input: { id: string }): Promise<HoldSnapshot | null>;
  listHolds(input?: ListHoldsInput): Promise<HoldPage>;
  summary(input: SummaryInput): Promise<UsageSummary>;
  pruneHistory(input: PruneHistoryInput): Promise<{ pruned: number }>;
}

interface HistoryStore {
  positions(
    input: ListHoldsInput,
    after: Position | undefined,
    limit: number,
  ): Promise<Position[]>;
  read(
    ids: string[],
    status?: HoldStatus,
    budgetId?: string,
  ): Promise<HoldSnapshot[]>;
  metrics(ids: string[]): Promise<Metrics[]>;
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

function filters({ from, to, budgetId, status }: ListHoldsInput) {
  if (budgetId !== undefined && !isUsageId(budgetId))
    throw new RangeError("Invalid budget id.");
  if (status !== undefined && !statuses.includes(status))
    throw new RangeError("Invalid hold status.");
  const start = from === undefined ? undefined : date(from);
  const end = to === undefined ? undefined : date(to);
  if (start && end && start >= end)
    throw new RangeError("Expected from before to.");
  return { from: start, to: end, budgetId, status };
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

export function historyApi(store: HistoryStore): HistoryApi {
  return {
    async getHold({ id }) {
      if (!validId(id)) throw new RangeError("Invalid hold id.");
      return (await store.read([id]))[0] ?? null;
    },

    async listHolds(input = {}) {
      const query = filters(input);
      const limit = batchSize(input.limit ?? 50);
      let after =
        input.cursor === undefined ? undefined : position(input.cursor);
      const holds: HoldSnapshot[] = [];
      // Budget membership and status live in separate tables. Advance past
      // nonmatching rows, but expose a cursor only for the last returned row.
      const size = query.budgetId && query.status ? 100 : limit + 1;
      for (;;) {
        const keys = await store.positions(query, after, size);
        if (!keys.length) break;
        const rows = await store.read(
          keys.map((key) => key.id),
          query.status,
          query.budgetId,
        );
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const key of keys) {
          const hold = byId.get(key.id);
          if (
            !hold ||
            (query.budgetId &&
              !hold.budgets.some(({ id }) => id === query.budgetId))
          )
            continue;
          const last = holds.at(-1);
          if (last && holds.length === limit)
            return { holds, nextCursor: cursor(last) };
          holds.push(hold);
        }
        if (keys.length < size) break;
        after = keys.at(-1);
      }
      return { holds, nextCursor: null };
    },

    async summary(input) {
      if (!isUsageId(input.budgetId))
        throw new RangeError("Invalid budget id.");
      const query = filters({
        budgetId: input.budgetId,
        from: input.from,
        to: input.to,
      });
      const result: UsageSummary = {
        budgetId: input.budgetId,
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
      let after: Position | undefined;
      for (;;) {
        const keys = await store.positions(query, after, 100);
        if (!keys.length) break;
        for (const row of await store.metrics(keys.map((key) => key.id))) {
          result.counts[row.status]++;
          if (row.status === "settled") {
            result.settledCredits = asNumber(
              result.settledCredits + asNumber(row.settledCredits),
            );
            if (row.inputTokens === null && row.outputTokens === null)
              result.unreported++;
            for (const field of tokenFields) {
              if (row[field] !== null)
                result[field] = asNumber((result[field] ?? 0) + row[field]);
            }
          } else if (row.status !== "released") {
            result.reservedCredits = asNumber(
              result.reservedCredits + row.reservedCredits,
            );
          }
        }
        if (keys.length < 100) break;
        after = keys.at(-1);
      }
      return result;
    },

    async pruneHistory({ before, limit = 100 }) {
      return { pruned: await store.prune(date(before), batchSize(limit)) };
    },
  };
}
