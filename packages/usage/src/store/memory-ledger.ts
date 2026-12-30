import { compareIds, byExpiry } from "./expiry";
import { asNumber, checkCapacity, usageError } from "./credits";
import { historyApi, tokenFields, type HoldSnapshot } from "./history";
import {
  inactiveStatus,
  messageKey,
  operationKey,
  sourceFor,
  type BudgetSnapshot,
  type TurnKey,
  type UsageStore,
} from "./ledger";

type BudgetRow = Omit<BudgetSnapshot, "id" | "remaining">;

/**
 * Test ledger. Each write runs synchronously through the last map update,
 * so another turn cannot observe a partly applied reservation.
 */
export function createMemoryLedger(): UsageStore {
  const budgets = new Map<string, BudgetRow>();
  const open = new Map<string, HoldSnapshot>();
  const operations = new Map<string, HoldSnapshot>();
  const history = new Map<string, HoldSnapshot>();
  const settled = new Map<string, string>();

  function matchingHold(input: TurnKey) {
    const hold = history.get(input.holdId);
    return hold &&
      hold.subjectId === input.subjectId &&
      hold.agent === input.agent &&
      hold.userMessageId === input.userMessageId
      ? hold
      : undefined;
  }

  function close(
    hold: HoldSnapshot,
    reason: "release" | "usage" | "expired",
    now: Date,
    credits: number | null,
  ) {
    const updates = hold.budgets.map(({ id }) => {
      const row = budgets.get(id);
      if (!row || row.openHolds < 1) throw usageError("STORE_UNAVAILABLE");
      return {
        row,
        used: asNumber(row.used - hold.reservedCredits + (credits ?? 0)),
      };
    });
    for (const { row, used } of updates) {
      row.used = used;
      row.openHolds--;
    }
    if (credits !== null) settled.set(operationKey(hold), hold.id);
    operations.delete(operationKey(hold));
    open.delete(messageKey(hold));
    hold.settledCredits = credits;
    hold.status = credits === null ? "released" : "settled";
    hold.closedAt = new Date(now);
    hold.closeReason = reason;
  }

  function rows(ids: string[]) {
    return ids.flatMap((id) => history.get(id) ?? []);
  }

  return {
    ...historyApi({
      async positions(
        { status, budgetId, agent, subjectId, modelId, provider, from, to },
        after,
        limit,
      ) {
        return [...history.values()]
          .filter(
            (row) =>
              (!status || row.status === status) &&
              (agent === undefined || row.agent === agent) &&
              (subjectId === undefined || row.subjectId === subjectId) &&
              (modelId === undefined || row.modelId === modelId) &&
              (provider === undefined || row.provider === provider) &&
              (!budgetId || row.budgets.some(({ id }) => id === budgetId)) &&
              (!from || row.createdAt >= from) &&
              (!to || row.createdAt < to) &&
              (!after ||
                row.createdAt < after.createdAt ||
                (+row.createdAt === +after.createdAt && row.id < after.id)),
          )
          .sort((a, b) => +b.createdAt - +a.createdAt || (a.id < b.id ? 1 : -1))
          .slice(0, limit);
      },
      async read(ids, { status } = {}) {
        return structuredClone(
          rows(ids).filter((row) => !status || row.status === status),
        );
      },
      async metrics(ids) {
        return rows(ids);
      },
      async prune(before, limit) {
        const closed = [...history.values()]
          .filter((row) => row.closedAt && row.closedAt < before)
          .sort(
            (a, b) =>
              Number(a.closedAt) - Number(b.closedAt) || (a.id < b.id ? -1 : 1),
          )
          .slice(0, limit);
        for (const row of closed) history.delete(row.id);
        return closed.length;
      },
    }),

    async getOperation(input) {
      const key = operationKey(input);
      const hold = operations.get(key);
      if (hold?.status === "pending" || hold?.status === "liable") {
        return { attemptId: hold.id, status: hold.status, pruned: false };
      }
      const attemptId = settled.get(key);
      if (attemptId === undefined) return null;
      return { attemptId, status: "settled", pruned: !history.has(attemptId) };
    },

    async admit(input) {
      const key = messageKey(input);
      const operation = operationKey(input);
      if (
        open.has(key) ||
        operations.has(operation) ||
        history.has(input.holdId)
      ) {
        throw usageError("TURN_IN_PROGRESS", "This turn is already running.");
      }
      if (settled.has(operation)) {
        throw usageError("TURN_SETTLED", "This turn already settled.");
      }

      const { hold, budgets: limits, metadata, pricingVersion } = input.quote;
      const ordered = [...limits].sort((a, b) => compareIds(a.id, b.id));
      const updates = ordered.map(({ id, limit, maxOpenHolds }) => {
        const current = budgets.get(id);
        const used = current?.used ?? 0;
        const openHolds = current?.openHolds ?? 0;
        checkCapacity(used, hold, limit, openHolds, maxOpenHolds);
        return {
          id,
          used: used + hold,
          limit,
          openHolds: openHolds + 1,
          maxOpenHolds: maxOpenHolds ?? null,
        };
      });
      const row: HoldSnapshot = {
        id: input.holdId,
        agent: input.agent,
        subjectId: input.subjectId,
        userMessageId: input.userMessageId,
        trigger: input.trigger,
        source: sourceFor(input.trigger),
        operationId: input.operationId,
        modelId: input.modelId ?? null,
        provider: input.provider ?? null,
        pricingVersion: pricingVersion ?? null,
        metadata: structuredClone(metadata ?? null),
        status: "pending",
        reservedCredits: hold,
        settledCredits: null,
        budgets: structuredClone(ordered),
        createdAt: new Date(input.now),
        expiresAt: new Date(input.now.getTime() + input.pendingTtlMs),
        liableAt: null,
        closedAt: null,
        closeReason: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
      };
      for (const { id, ...budget } of updates) budgets.set(id, budget);
      operations.set(operation, row);
      open.set(key, row);
      history.set(row.id, row);
    },

    async markLiable(input, liableTtlMs) {
      const hold = matchingHold(input);
      const now = new Date();
      if (!hold || hold.status !== "pending" || hold.expiresAt <= now) {
        throw usageError("STORE_UNAVAILABLE", "The hold is not pending.");
      }
      hold.status = "liable";
      hold.liableAt = now;
      hold.expiresAt = new Date(now.getTime() + liableTtlMs);
    },

    async deferExpiry(id, until) {
      const hold = history.get(id);
      if (hold?.status !== "liable") return { status: inactiveStatus(hold) };
      if (hold.expiresAt >= until) return { status: "unchanged" };
      hold.expiresAt = new Date(until);
      return { status: "deferred" };
    },

    async settle(input) {
      const hold = matchingHold(input);
      if (hold?.status !== "liable") return { status: inactiveStatus(hold) };
      close(hold, "usage", new Date(), input.credits);
      for (const field of tokenFields) hold[field] = input[field] ?? null;
      return { status: "settled" };
    },

    async release(input) {
      const hold = matchingHold(input);
      if (hold?.status === "pending" || hold?.status === "liable")
        close(hold, "release", new Date(), null);
    },

    async abandon() {
      // Liable holds stay charged until settlement or expiry.
    },

    async budget(id) {
      const row = budgets.get(id) ?? {
        used: 0,
        limit: 0,
        openHolds: 0,
        maxOpenHolds: null,
      };
      return { id, ...row, remaining: Math.max(0, row.limit - row.used) };
    },

    async releaseExpired(now, limit) {
      let released = 0;
      let kept = 0;
      const expired = [...open.values()]
        .filter((hold) => hold.expiresAt <= now)
        .sort(byExpiry)
        .slice(0, limit);
      for (const hold of expired) {
        const liable = hold.status === "liable";
        close(hold, "expired", now, liable ? hold.reservedCredits : null);
        if (liable) kept++;
        else released++;
      }
      return { released, kept };
    },
  };
}
