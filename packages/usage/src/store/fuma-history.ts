import type { UsageOrm as Orm } from "../fuma-db";
import { asNumber, usageError } from "./credits";
import {
  historyApi,
  tokenFields,
  type HoldSnapshot,
  type HoldStatus,
} from "./history";
import { sourceFor, type BudgetQuote, type UsageMetadata } from "./ledger";

function nullable(value: bigint | null) {
  return value == null ? null : asNumber(value);
}

function metrics(
  row: Record<(typeof tokenFields)[number], bigint | null> & {
    status: string;
    reservedCredits: bigint;
    settledCredits: bigint | null;
  },
) {
  const status = row.status;
  if (
    status !== "pending" &&
    status !== "liable" &&
    status !== "released" &&
    status !== "settled"
  ) {
    throw usageError("STORE_UNAVAILABLE");
  }
  return {
    status: status as HoldStatus,
    reservedCredits: asNumber(row.reservedCredits),
    settledCredits: nullable(row.settledCredits),
    inputTokens: nullable(row.inputTokens),
    outputTokens: nullable(row.outputTokens),
    cacheReadTokens: nullable(row.cacheReadTokens),
    cacheWriteTokens: nullable(row.cacheWriteTokens),
    reasoningTokens: nullable(row.reasoningTokens),
  };
}

function openStatus(status?: HoldStatus) {
  return status === "pending" || status === "liable";
}

export function fumaHistory(
  withStore: <T>(run: (db: Orm) => Promise<T>) => Promise<T>,
) {
  return historyApi({
    positions({ budgetId, status, from, to }, after, limit) {
      return withStore(async (db) => {
        // Each (time, ID) pair is unique. FumaDB's grouped query preserves
        // multi-column ordering on Prisma as well as Kysely and Drizzle.
        // Inspect open turns via the status index so an empty result never
        // requires scanning a budget's entire settled history.
        if (budgetId !== undefined && !openStatus(status)) {
          const links = await db.aggregate("usageHoldBudget", {
            groupBy: ["createdAt", "holdId"],
            where: (b) =>
              b.and(
                b("budgetId", "=", budgetId),
                from ? b("createdAt", ">=", from) : true,
                to ? b("createdAt", "<", to) : true,
                after
                  ? b.or(
                      b("createdAt", "<", after.createdAt),
                      b.and(
                        b("createdAt", "=", after.createdAt),
                        b("holdId", "<", after.id),
                      ),
                    )
                  : true,
              ),
            orderBy: [
              ["group.createdAt", "desc"],
              ["group.holdId", "desc"],
            ],
            limit,
          });
          return links.map(({ group }) => ({
            id: group.holdId,
            createdAt: group.createdAt,
          }));
        }
        const rows = await db.aggregate("usageHold", {
          groupBy: ["createdAt", "id"],
          where: (b) =>
            b.and(
              status ? b("status", "=", status) : true,
              from ? b("createdAt", ">=", from) : true,
              to ? b("createdAt", "<", to) : true,
              after
                ? b.or(
                    b("createdAt", "<", after.createdAt),
                    b.and(
                      b("createdAt", "=", after.createdAt),
                      b("id", "<", after.id),
                    ),
                  )
                : true,
            ),
          orderBy: [
            ["group.createdAt", "desc"],
            ["group.id", "desc"],
          ],
          limit,
        });
        return rows.map(({ group }) => group);
      });
    },

    read(ids, status, budgetId) {
      return withStore(async (db) => {
        if (budgetId && openStatus(status)) {
          const membership = await db.findMany("usageHoldBudget", {
            select: ["holdId"],
            where: (b) =>
              b.and(b("budgetId", "=", budgetId), b("holdId", "in", ids)),
          });
          if (!membership.length) return [];
          ids = membership.map(({ holdId }) => holdId);
        }
        const holds = await db.findMany("usageHold", {
          where: (b) =>
            b.and(b("id", "in", ids), status ? b("status", "=", status) : true),
        });
        if (!holds.length) return [];
        const links = await db.findMany("usageHoldBudget", {
          select: ["holdId", "budgetId", "limitCredits"],
          where: (b) =>
            b(
              "holdId",
              "in",
              holds.map(({ id }) => id),
            ),
          orderBy: ["budgetId", "asc"],
        });
        const byHold = new Map<string, BudgetQuote[]>();
        for (const link of links) {
          const budgets = byHold.get(link.holdId) ?? [];
          budgets.push({
            id: link.budgetId,
            limit: asNumber(link.limitCredits),
          });
          byHold.set(link.holdId, budgets);
        }
        return holds.map((hold): HoldSnapshot => {
          const budgets = byHold.get(hold.id);
          if (!budgets || budgets.length !== hold.budgetCount)
            throw usageError("STORE_UNAVAILABLE");
          const trigger = hold.trigger;
          if (
            (trigger !== "generate" &&
              trigger !== "submit-message" &&
              trigger !== "regenerate-message" &&
              trigger !== "continue") ||
            hold.source !== sourceFor(trigger)
          )
            throw usageError("STORE_UNAVAILABLE");
          return {
            id: hold.id,
            agent: hold.agent,
            subjectId: hold.subjectId,
            userMessageId: hold.userMessageId,
            trigger,
            operationId: hold.operationId,
            source: sourceFor(trigger),
            provider: hold.provider,
            modelId: hold.modelId,
            pricingVersion: hold.pricingVersion,
            metadata:
              hold.metadata === null
                ? null
                : (JSON.parse(hold.metadata) as UsageMetadata),
            createdAt: hold.createdAt,
            liableAt: hold.liableAt,
            expiresAt: hold.expiresAt,
            closedAt: hold.closedAt,
            closeReason: hold.closeReason as HoldSnapshot["closeReason"],
            budgets,
            ...metrics(hold),
          };
        });
      });
    },

    metrics(ids) {
      return withStore(async (db) => {
        const rows = await db.findMany("usageHold", {
          select: [
            "status",
            "reservedCredits",
            "settledCredits",
            ...tokenFields,
          ],
          where: (b) => b("id", "in", ids),
        });
        return rows.map(metrics);
      });
    },

    prune(before, limit) {
      return withStore((db) =>
        db.transaction(async (tx) => {
          const holds = await tx.findMany("usageHold", {
            select: [
              "id",
              "subjectId",
              "agent",
              "userMessageId",
              "trigger",
              "operationId",
              "status",
            ],
            where: (b) =>
              b.and(
                b.isNull("active"),
                b("closedAt", "<", before),
                b("status", "in", ["settled", "released"]),
              ),
            orderBy: ["closedAt", "asc"],
            limit,
          });
          // Always delete in the same order across overlapping cleanup jobs.
          holds.sort((a, b) => (a.id < b.id ? -1 : 1));
          let count = 0;
          for (const {
            id,
            subjectId,
            agent,
            userMessageId,
            trigger,
            operationId,
            status,
          } of holds) {
            await tx.deleteMany("usageHoldBudget", {
              where: (b) => b("holdId", "=", id),
            });
            const deleted = await tx.deleteMany("usageHold", {
              where: (b) =>
                b.and(
                  b("id", "=", id),
                  b.isNull("active"),
                  b("status", "=", status),
                  b("closedAt", "<", before),
                ),
            });
            if (!deleted.count) continue; // Another cleanup already committed.
            count++;
            if (status === "released") continue;
            const existing = await tx.findFirst("usageSettledTurn", {
              select: ["id"],
              where: (b) =>
                b.and(
                  b("subjectId", "=", subjectId),
                  b("agent", "=", agent),
                  b("trigger", "=", trigger),
                  b("operationId", "=", operationId),
                ),
            });
            if (!existing)
              await tx.create("usageSettledTurn", {
                id,
                subjectId,
                agent,
                userMessageId,
                trigger,
                operationId,
              });
          }
          return count;
        }),
      );
    },
  });
}
