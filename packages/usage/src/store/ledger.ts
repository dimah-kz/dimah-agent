import type { HistoryApi } from "./history";
import type { TurnTrigger } from "@dimah-agent/server";

export interface BudgetQuote {
  id: string;
  limit: number;
  /** Maximum pending and liable holds on this budget, including this turn. */
  maxOpenHolds?: number;
}

export type UsageMetadata = Readonly<Record<string, string>>;

export interface UsageQuote {
  pricingVersion?: string;
  metadata?: UsageMetadata;
  hold: number;
  budgets: readonly BudgetQuote[];
}

export interface BudgetSnapshot {
  id: string;
  used: number;
  limit: number;
  remaining: number;
  /** Pending and liable holds, including those awaiting expiry cleanup. */
  openHolds: number;
  /** Cap on the last successful reservation, or null if uncapped. */
  maxOpenHolds: number | null;
}

export interface OperationKey {
  subjectId: string;
  agent: string;
  trigger: TurnTrigger;
  operationId: string;
}

export interface OperationSnapshot {
  attemptId: string;
  status: "pending" | "liable" | "settled";
  /** Only the settled replay key remains after pruning. */
  pruned: boolean;
}

export interface AdmitInput extends TurnKey, OperationKey {
  modelId?: string;
  provider?: string;
  quote: UsageQuote;
  now: Date;
  pendingTtlMs: number;
}

export interface RecoveryInput {
  /** The exact attempt, never the reusable message or operation ID. */
  id: string;
  credits: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}

export type SettleInput = TurnKey & Omit<RecoveryInput, "id">;

type InactiveStatus = "already-settled" | "expired" | "not-liable";

export type SettlementResult = { status: "settled" | InactiveStatus };

export type DeferExpiryResult = {
  status: "deferred" | "unchanged" | InactiveStatus;
};

/** Explain why a write requiring a liable attempt could not proceed. */
export function inactiveStatus(
  hold: { status: string; closeReason: string | null } | null | undefined,
): InactiveStatus {
  if (hold?.closeReason === "expired") return "expired";
  return hold?.status === "settled" ? "already-settled" : "not-liable";
}

export interface UsageLedger {
  admit(input: AdmitInput): Promise<void>;
  /** Replace the pending deadline with a liability deadline for this attempt. */
  markLiable(input: TurnKey, liableTtlMs: number): Promise<void>;
  deferExpiry(id: string, until: Date): Promise<DeferExpiryResult>;
  settle(input: SettleInput): Promise<SettlementResult>;
  /** Only called if the provider never started, including a later hook denial. */
  release(input: TurnKey): Promise<void>;
  abandon(input: TurnKey): Promise<void>;
  getOperation(input: OperationKey): Promise<OperationSnapshot | null>;
  budget(id: string): Promise<BudgetSnapshot>;
  releaseExpired(
    now: Date,
    limit?: number,
  ): Promise<{ released: number; kept: number }>;
}

/** Only bundled stores implement both contracts. */
export type UsageStore = UsageLedger & HistoryApi;

/** Keep the write protocol private while allowing tests to share a store. */
export const memoryStore = Symbol("memoryStore");
export interface MemoryLedger {
  readonly [memoryStore]: UsageStore;
}

export interface TurnKey {
  /** Identifies the exact reservation when a turn is retried or regenerated. */
  holdId: string;
  subjectId: string;
  agent: string;
  userMessageId: string;
}

export function sourceFor(trigger: TurnTrigger) {
  return trigger === "generate" ? "job" : "chat";
}

export function messageKey(
  input: Pick<AdmitInput, "subjectId" | "agent" | "trigger" | "userMessageId">,
): string {
  return JSON.stringify([
    input.subjectId,
    input.agent,
    sourceFor(input.trigger),
    input.userMessageId,
  ]);
}

export function operationKey(input: OperationKey): string {
  return JSON.stringify([
    input.subjectId,
    input.agent,
    input.trigger,
    input.operationId,
  ]);
}
