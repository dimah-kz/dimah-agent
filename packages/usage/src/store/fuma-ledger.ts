import { compareIds, byExpiry } from "./expiry";
import { UniqueConstraintError } from "fumadb";
import { increment } from "fumadb/query";
import { isAgentError } from "@dimah-agent/server";
import { reportFor } from "./report";
import { fumaHistory } from "./fuma-history";
import { asNumber, checkCapacity, MAX_OPEN_HOLDS, usageError } from "./credits";
import {
  USAGE_SCHEMA_VERSION,
  currentOrm,
  type AgentUsageClient,
  type UsageOrm as Orm,
} from "../fuma-db";
import {
  inactiveStatus,
  sourceFor,
  type AdmitInput,
  type BudgetQuote,
  type DeferExpiryResult,
  type OperationKey,
  type OperationSnapshot,
  type TurnKey,
  type UsageStore,
  type SettlementResult,
} from "./ledger";

const MAX_CREDITS = BigInt(Number.MAX_SAFE_INTEGER);
const EXPIRY_BATCH_SIZE = 100;

export function createFumaLedger(client: AgentUsageClient): UsageStore {
  async function withStore<T>(run: (db: Orm) => Promise<T>): Promise<T> {
    try {
      const version = await client.version();
      if (version !== USAGE_SCHEMA_VERSION) {
        throw usageError(
          "STORE_UNAVAILABLE",
          "The usage schema is unavailable.",
          new Error(
            `Usage schema is ${version}, expected ${USAGE_SCHEMA_VERSION}.`,
          ),
        );
      }
      return await run(currentOrm(client));
    } catch (error) {
      if (isAgentError(error)) throw error;
      throw usageError("STORE_UNAVAILABLE", "The usage store failed.", error);
    }
  }

  return {
    ...fumaHistory(withStore, reportFor(client.adapter)),
    getOperation(input) {
      return withStore((db) => findOperation(db, input, "open-or-settled"));
    },

    admit(input) {
      return withStore(async (db) => {
        const budgets = [...input.quote.budgets].sort((a, b) =>
          compareIds(a.id, b.id),
        );
        // A competing insert of a new budget aborts the PostgreSQL
        // transaction. Retry the entire admission, including the turn key.
        for (let attempt = 0; ; attempt++) {
          try {
            await db.transaction(async (tx) => {
              await openHold(tx, input);
              for (const budget of budgets) {
                await reserveBudget(tx, budget, input.quote.hold);
              }
              await tx.createMany(
                "usageHoldBudget",
                budgets.map(({ id, limit, maxOpenHolds }) => ({
                  holdId: input.holdId,
                  createdAt: input.now,
                  budgetId: id,
                  limitCredits: BigInt(limit),
                  maxOpenHolds: maxOpenHolds ?? null,
                })),
              );
            });
            return;
          } catch (error) {
            if (
              !(error instanceof UniqueConstraintError) ||
              attempt >= budgets.length
            ) {
              throw error;
            }
          }
        }
      });
    },

    markLiable(input, liableTtlMs) {
      return withStore((db) =>
        db.transaction(async (tx) => {
          const now = new Date();
          const { count } = await tx.updateMany("usageHold", {
            where: (b) =>
              b.and(
                b("id", "=", input.holdId),
                b("subjectId", "=", input.subjectId),
                b("agent", "=", input.agent),
                b("userMessageId", "=", input.userMessageId),
                b("active", "=", true),
                b("status", "=", "pending"),
                b("expiresAt", ">", now),
              ),
            set: {
              status: "liable",
              liableAt: now,
              expiresAt: new Date(now.getTime() + liableTtlMs),
            },
          });
          if (count !== 1) {
            throw usageError("STORE_UNAVAILABLE", "The hold is not pending.");
          }
        }),
      );
    },

    deferExpiry(id, until) {
      return withStore((db) =>
        db.transaction(async (tx): Promise<DeferExpiryResult> => {
          // Expiry rechecks this deadline on its closing write, even if a
          // worker selected the attempt before this extension committed.
          const { count } = await tx.updateMany("usageHold", {
            where: (b) =>
              b.and(
                b("id", "=", id),
                b("active", "=", true),
                b("status", "=", "liable"),
                b("expiresAt", "<", until),
              ),
            set: { expiresAt: until },
          });
          if (count === 1) return { status: "deferred" };
          const hold = await tx.findFirst("usageHold", {
            select: ["status", "active", "closeReason", "expiresAt"],
            where: (b) => b("id", "=", id),
          });
          if (
            hold?.active &&
            hold.status === "liable" &&
            hold.expiresAt >= until
          )
            return { status: "unchanged" };
          return { status: inactiveStatus(hold) };
        }),
      );
    },

    settle(input) {
      return withStore((db) =>
        db.transaction(async (tx): Promise<SettlementResult> => {
          const changed = await closeHold(tx, input, {
            reason: "usage",
            credits: BigInt(input.credits),
            inputTokens: input.inputTokens,
            outputTokens: input.outputTokens,
            cacheReadTokens: input.cacheReadTokens,
            cacheWriteTokens: input.cacheWriteTokens,
            reasoningTokens: input.reasoningTokens,
          });
          if (changed) return { status: "settled" };
          // An expiry worker or another settlement may have won the same row.
          const hold = await tx.findFirst("usageHold", {
            select: ["status", "closeReason"],
            where: (b) =>
              b.and(
                b("id", "=", input.holdId),
                b("subjectId", "=", input.subjectId),
                b("agent", "=", input.agent),
                b("userMessageId", "=", input.userMessageId),
              ),
          });
          return { status: inactiveStatus(hold) };
        }),
      );
    },

    release(input) {
      return withStore((db) =>
        db.transaction(async (tx) => {
          // A later beforeProvider hook can still stop this exact attempt.
          await closeHold(tx, input, { reason: "release" });
        }),
      );
    },

    async abandon() {
      // Liable holds stay charged until settlement or expiry.
    },

    budget(id) {
      return withStore(async (db) => {
        const row = await db.findFirst("usageBudget", {
          where: (b) => b("id", "=", id),
        });
        const used = row ? asNumber(row.usedCredits) : 0;
        const limit = row ? asNumber(row.limitCredits) : 0;
        return {
          id,
          used,
          limit,
          remaining: Math.max(0, limit - used),
          openHolds: row ? asNumber(row.openHolds) : 0,
          maxOpenHolds: row?.maxOpenHolds ?? null,
        };
      });
    },

    releaseExpired(now, limit = Number.POSITIVE_INFINITY) {
      return withStore(async (db) => {
        let released = 0;
        let kept = 0;
        let remaining = limit;
        // Two indexed scans keep a single oldest-first work budget across states.
        // Count lost races as work. Only successful closes count in the result.
        while (remaining > 0) {
          const size = Math.min(EXPIRY_BATCH_SIZE, remaining);
          const candidates = [];
          for (const status of ["pending", "liable"] as const) {
            const rows = await db.findMany("usageHold", {
              select: [
                "id",
                "subjectId",
                "agent",
                "userMessageId",
                "reservedCredits",
                "expiresAt",
              ],
              where: (b) =>
                b.and(
                  b("status", "=", status),
                  b("expiresAt", "<=", now),
                  b("active", "=", true),
                ),
              // Prisma uses a single ordering field here. Break ties within the batch.
              orderBy: ["expiresAt", "asc"],
              limit: size,
            });
            for (const row of rows) candidates.push({ ...row, status });
          }
          for (const hold of candidates.sort(byExpiry).slice(0, size)) {
            remaining--;
            const changed = await db.transaction((tx) =>
              closeHold(
                tx,
                { ...hold, holdId: hold.id },
                {
                  reason: "expired",
                  now,
                  status: hold.status,
                  credits:
                    hold.status === "liable" ? hold.reservedCredits : null,
                },
              ),
            );
            if (hold.status === "pending") released += changed;
            else kept += changed;
          }
          if (candidates.length < size) break;
        }
        return { released, kept };
      });
    },
  };
}

/** Acquire the unique turn key before checking history or touching budgets. */
async function openHold(tx: Orm, input: AdmitInput): Promise<void> {
  try {
    await tx.create("usageHold", {
      id: input.holdId,
      subjectId: input.subjectId,
      agent: input.agent,
      userMessageId: input.userMessageId,
      trigger: input.trigger,
      operationId: input.operationId,
      source: sourceFor(input.trigger),
      modelId: input.modelId ?? null,
      provider: input.provider ?? null,
      pricingVersion: input.quote.pricingVersion ?? null,
      metadata: input.quote.metadata
        ? JSON.stringify(input.quote.metadata)
        : null,
      status: "pending",
      active: true,
      reservedCredits: BigInt(input.quote.hold),
      budgetCount: input.quote.budgets.length,
      createdAt: input.now,
      expiresAt: new Date(input.now.getTime() + input.pendingTtlMs),
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      throw usageError("TURN_IN_PROGRESS", "This turn is already running.");
    }
    throw error;
  }

  // The pending row we just inserted already owns the active key.
  if (await findOperation(tx, input, "settled"))
    throw usageError("TURN_SETTLED", "This turn already settled.");
}

async function findOperation(
  db: Orm,
  input: OperationKey,
  scope: "open-or-settled" | "settled",
): Promise<OperationSnapshot | null> {
  // Read live history first. A pruning transaction atomically moves the
  // replay guard from that history into the compact table.
  const hold = await db.findFirst("usageHold", {
    select: ["id", "status"],
    where: (b) =>
      b.and(
        b("subjectId", "=", input.subjectId),
        b("agent", "=", input.agent),
        b("trigger", "=", input.trigger),
        b("operationId", "=", input.operationId),
        scope === "settled"
          ? b("status", "=", "settled")
          : b("status", "in", ["pending", "liable", "settled"]),
      ),
  });
  if (hold) {
    const { id, status } = hold;
    if (status !== "pending" && status !== "liable" && status !== "settled")
      throw usageError("STORE_UNAVAILABLE");
    return { attemptId: id, status, pruned: false };
  }
  const compact = await db.findFirst("usageSettledTurn", {
    select: ["id"],
    where: (b) =>
      b.and(
        b("subjectId", "=", input.subjectId),
        b("agent", "=", input.agent),
        b("operationId", "=", input.operationId),
        input.trigger === "generate" || input.trigger === "submit-message"
          ? b("trigger", "in", [input.trigger, "legacy"])
          : b("trigger", "=", input.trigger),
      ),
  });
  return compact
    ? { attemptId: compact.id, status: "settled", pruned: true }
    : null;
}

async function reserveBudget(
  tx: Orm,
  { id, limit, maxOpenHolds }: BudgetQuote,
  hold: number,
): Promise<void> {
  if (hold > limit) {
    throw usageError("QUOTA_EXCEEDED", "Not enough credit for this turn.");
  }
  const existing = await tx.findFirst("usageBudget", {
    where: (b) => b("id", "=", id),
  });
  if (!existing) {
    await tx.create("usageBudget", {
      id,
      usedCredits: BigInt(hold),
      limitCredits: BigInt(limit),
      openHolds: 1,
      maxOpenHolds: maxOpenHolds ?? null,
    });
    return;
  }

  checkCapacity(
    asNumber(existing.usedCredits),
    hold,
    limit,
    existing.openHolds,
    maxOpenHolds,
  );
  // Another transaction can take the last credit or slot after the read.
  // Enforce both limits on the write, before incrementing either counter.
  const { count } = await tx.updateMany("usageBudget", {
    where: (b) =>
      b.and(
        b("id", "=", id),
        b("usedCredits", ">=", 0n),
        b("usedCredits", "<=", BigInt(limit - hold)),
        b("openHolds", ">=", 0),
        b("openHolds", "<", maxOpenHolds ?? MAX_OPEN_HOLDS),
      ),
    set: {
      usedCredits: increment(BigInt(hold)),
      limitCredits: BigInt(limit),
      openHolds: increment(1),
      maxOpenHolds: maxOpenHolds ?? null,
    },
  });
  if (count === 1) return;

  // Re-read only to explain a lost race. This attempt must roll back.
  const current = await tx.findFirst("usageBudget", {
    where: (b) => b("id", "=", id),
  });
  if (current)
    checkCapacity(
      asNumber(current.usedCredits),
      hold,
      limit,
      current.openHolds,
      maxOpenHolds,
    );
  throw usageError("STORE_UNAVAILABLE", "The budget changed during admission.");
}

type Outcome =
  | {
      reason: "usage";
      credits: bigint;
      inputTokens?: number;
      outputTokens?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      reasoningTokens?: number;
    }
  | { reason: "release" }
  | {
      reason: "expired";
      now: Date;
      status: "pending" | "liable";
      credits: bigint | null;
    };

/** Only the transaction that closes the attempt may adjust its budgets. */
async function closeHold(tx: Orm, key: TurnKey, outcome: Outcome) {
  const expiry = outcome.reason === "expired" ? outcome : undefined;
  const usage = outcome.reason === "usage" ? outcome : undefined;
  const settled = outcome.reason === "release" ? null : outcome.credits;
  const [hold] = await tx
    .updateMany("usageHold", {
      where: (b) =>
        b.and(
          b("id", "=", key.holdId),
          b("subjectId", "=", key.subjectId),
          b("agent", "=", key.agent),
          b("userMessageId", "=", key.userMessageId),
          b("active", "=", true),
          outcome.reason === "release"
            ? b("status", "in", ["pending", "liable"])
            : b("status", "=", expiry?.status ?? "liable"),
          expiry ? b("expiresAt", "<=", expiry.now) : true,
        ),
      set: {
        active: null,
        status: settled === null ? "released" : "settled",
        closedAt: expiry?.now ?? new Date(),
        closeReason: outcome.reason,
        settledCredits: settled,
        inputTokens:
          usage?.inputTokens == null ? null : BigInt(usage.inputTokens),
        outputTokens:
          usage?.outputTokens == null ? null : BigInt(usage.outputTokens),
        cacheReadTokens:
          usage?.cacheReadTokens == null ? null : BigInt(usage.cacheReadTokens),
        cacheWriteTokens:
          usage?.cacheWriteTokens == null
            ? null
            : BigInt(usage.cacheWriteTokens),
        reasoningTokens:
          usage?.reasoningTokens == null ? null : BigInt(usage.reasoningTokens),
      },
    })
    .forceReturning();
  if (!hold) return 0;
  const reserved = BigInt(asNumber(hold.reservedCredits));
  const delta = (settled ?? 0n) - reserved;
  const shares = await tx.findMany("usageHoldBudget", {
    select: ["budgetId"],
    where: (b) => b("holdId", "=", hold.id),
  });
  if (!reserved || !shares.length || shares.length !== hold.budgetCount) {
    throw usageError("STORE_UNAVAILABLE");
  }
  for (const share of shares.sort((a, b) =>
    compareIds(a.budgetId, b.budgetId),
  )) {
    const { count } = await tx.updateMany("usageBudget", {
      where: (b) =>
        b.and(
          b("id", "=", share.budgetId),
          b("usedCredits", ">=", reserved),
          b("openHolds", ">", 0),
          b(
            "usedCredits",
            "<=",
            delta > 0n ? MAX_CREDITS - delta : MAX_CREDITS,
          ),
        ),
      set: { usedCredits: increment(delta), openHolds: increment(-1) },
    });
    if (count !== 1) throw usageError("STORE_UNAVAILABLE");
  }
  return 1;
}
