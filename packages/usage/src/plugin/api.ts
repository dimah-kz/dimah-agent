import { isHoldId, isTurnTrigger, isUsageId } from "../schema/identifiers";
import { assertCredits } from "../store/credits";
import type { HistoryApi } from "../store/history";
import type {
  BudgetSnapshot,
  DeferExpiryResult,
  OperationKey,
  OperationSnapshot,
  RecoveryInput,
  SettlementResult,
  UsageStore,
} from "../store/ledger";
import { validateTokens } from "./validation";

export interface UsageApi extends HistoryApi {
  /** Find the open or settled attempt for this key. Released attempts do not block retries. */
  getOperation: (input: OperationKey) => Promise<OperationSnapshot | null>;
  recoverSettlement: (input: RecoveryInput) => Promise<SettlementResult>;
  /** Extend one liable attempt's recovery window without changing its reservation. */
  deferExpiry: (input: {
    id: string;
    until: Date;
  }) => Promise<DeferExpiryResult>;
  budget: (input: { id: string }) => Promise<BudgetSnapshot>;
  releaseExpired: (input?: { now?: Date; limit?: number }) => Promise<{
    released: number;
    kept: number;
  }>;
}

export function usageApi(ledger: UsageStore): UsageApi {
  return {
    async getOperation({ subjectId, agent, trigger, operationId }) {
      if (
        !isUsageId(subjectId) ||
        !isUsageId(agent) ||
        !isTurnTrigger(trigger) ||
        !isUsageId(operationId)
      ) {
        throw new RangeError("Invalid operation key.");
      }
      return ledger.getOperation({ subjectId, agent, trigger, operationId });
    },
    async deferExpiry({ id, until }) {
      if (!isHoldId(id)) throw new RangeError("Invalid attempt id.");
      if (
        !(until instanceof Date) ||
        !Number.isFinite(until.getTime()) ||
        until.getTime() <= Date.now()
      )
        throw new RangeError("Expected a future expiry date.");
      return ledger.deferExpiry(id, new Date(until));
    },
    async recoverSettlement({
      id,
      credits,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
    }) {
      const tokens = {
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
      };
      validateTokens(tokens);
      assertCredits(credits, "credits");
      const hold = await ledger.getHold({ id });
      if (!hold) return { status: "not-liable" };
      return ledger.settle({
        holdId: id,
        agent: hold.agent,
        subjectId: hold.subjectId,
        userMessageId: hold.userMessageId,
        credits,
        ...tokens,
      });
    },
    getHold: (input) => ledger.getHold(input),
    listHolds: (input) => ledger.listHolds(input),
    summary: (input) => ledger.summary(input),
    breakdown: (input) => ledger.breakdown(input),
    pruneHistory: (input) => ledger.pruneHistory(input),
    async budget({ id }) {
      if (!isUsageId(id)) throw new RangeError("Invalid budget id.");
      return ledger.budget(id);
    },
    async releaseExpired({ now = new Date(), limit } = {}) {
      if (!Number.isFinite(now.getTime())) {
        throw new RangeError("Invalid cleanup date.");
      }
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw new RangeError("Cleanup limit must be a positive safe integer.");
      return ledger.releaseExpired(new Date(now), limit);
    },
  };
}
