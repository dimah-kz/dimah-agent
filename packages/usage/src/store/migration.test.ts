import Database from "better-sqlite3";
import { drizzle as sqliteDrizzle } from "drizzle-orm/better-sqlite3";
import { drizzle as pgDrizzle } from "drizzle-orm/pglite";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { drizzleAdapter } from "../adapters/drizzle";
import { AgentUsage, USAGE_SCHEMA_VERSION } from "../fuma-db";
import { migrate } from "../migrate";
import { testDatabases } from "../test/databases";
import { importDrizzleSchema } from "../test/generated-schema";
import { createFumaLedger } from "./fuma-ledger";

describe.each(testDatabases.filter((db) => db.name.startsWith("kysely")))(
  "$name upgrade",
  (factory) => {
    it("counts open memberships from 1.1 before admitting another turn", async () => {
      const { client, close } = await factory.createUnmigrated();
      try {
        await (await client.createMigrator().migrateTo("1.1.0")).execute();
        const old = client.orm("1.1.0");
        const now = new Date();
        const identity = {
          subjectId: "arya",
          agent: "support",
          trigger: "generate" as const,
        };
        for (const id of ["team", "user", "empty"]) {
          await old.create("usageBudget", {
            id,
            usedCredits: id === "empty" ? 0n : id === "team" ? 25n : 10n,
            limitCredits: 100n,
          });
        }
        for (const status of [
          "pending",
          "liable",
          "released",
          "settled",
        ] as const) {
          const open = status === "pending" || status === "liable";
          const budgets = status === "pending" ? ["user", "team"] : ["team"];
          await old.create("usageHold", {
            ...identity,
            id: status,
            source: "job",
            userMessageId: status,
            operationId: status,
            status,
            active: open ? true : null,
            reservedCredits: 10n,
            budgetCount: budgets.length,
            createdAt: now,
            expiresAt: now,
            closedAt: open ? null : now,
            settledCredits: status === "settled" ? 5n : null,
          });
          for (const budgetId of budgets) {
            await old.create("usageHoldBudget", {
              holdId: status,
              budgetId,
              createdAt: now,
              limitCredits: 100n,
            });
          }
        }
        const ledger = createFumaLedger(client);
        await expect(ledger.budget("team")).rejects.toMatchObject({
          code: "STORE_UNAVAILABLE",
        });
        await migrate(client);
        await migrate(client);
        expect(await ledger.budget("team")).toMatchObject({
          used: 25,
          openHolds: 2,
          maxOpenHolds: null,
        });
        expect(await ledger.budget("user")).toMatchObject({
          used: 10,
          openHolds: 1,
        });
        expect(await ledger.budget("empty")).toMatchObject({ openHolds: 0 });
        const turn = {
          ...identity,
          holdId: "new",
          operationId: "new",
          userMessageId: "new",
          now,
          pendingTtlMs: 60_000,
          quote: {
            hold: 10,
            budgets: [{ id: "team", limit: 100, maxOpenHolds: 2 }],
          },
        };
        await expect(ledger.admit(turn)).rejects.toMatchObject({
          code: "TOO_MANY_OPEN_HOLDS",
        });
        expect(await ledger.releaseExpired(now)).toEqual({
          released: 1,
          kept: 1,
        });
        expect(await ledger.budget("team")).toMatchObject({
          used: 15,
          openHolds: 0,
        });
        expect(await ledger.budget("user")).toMatchObject({
          used: 0,
          openHolds: 0,
        });
        await ledger.admit(turn);
        expect(
          await ledger.getOperation({ ...identity, operationId: "settled" }),
        ).toMatchObject({ status: "settled" });
      } finally {
        await close();
      }
    });

    it("preserves live and compact replay guards, open attempts and balances from 1.0", async () => {
      const { client, close } = await factory.createUnmigrated();
      try {
        await (await client.createMigrator().migrateTo("1.0.0")).execute();
        const ledger = createFumaLedger(client);
        await expect(ledger.budget("team")).rejects.toMatchObject({
          code: "STORE_UNAVAILABLE",
        });
        const old = client.orm("1.0.0");
        const now = new Date();
        const identity = { subjectId: "arya", agent: "support" };
        await old.create("usageBudget", {
          id: "team",
          usedCredits: 27n,
          limitCredits: 100n,
        });
        for (const status of ["pending", "liable", "settled"] as const) {
          await old.create("usageHold", {
            ...identity,
            id: status,
            userMessageId: status,
            trigger: "generate",
            status,
            active: status === "settled" ? null : true,
            reservedCredits: 10n,
            budgetCount: 1,
            settledCredits: status === "settled" ? 7n : null,
            createdAt: now,
            expiresAt: new Date(+now + 60_000),
            liableAt: status === "pending" ? null : now,
            closedAt: status === "settled" ? now : null,
            closeReason: status === "settled" ? "usage" : null,
          });
          await old.create("usageHoldBudget", {
            holdId: status,
            budgetId: "team",
            createdAt: now,
            limitCredits: 100n,
          });
        }
        for (const id of ["old-a", "old-b"])
          await old.create("usageSettledTurn", {
            ...identity,
            id,
            userMessageId: id,
          });
        await migrate(client);
        await migrate(client);
        expect(await client.version()).toBe(USAGE_SCHEMA_VERSION);
        expect(await ledger.budget("team")).toMatchObject({
          used: 27,
          openHolds: 2,
        });
        const turn = (id: string) => ({
          ...identity,
          holdId: id,
          userMessageId: id,
          operationId: id,
          trigger: "generate" as const,
          now,
          quote: { hold: 10, budgets: [{ id: "team", limit: 100 }] },
          pendingTtlMs: 60_000,
        });
        await expect(
          ledger.admit({ ...turn("pending"), holdId: "overlap" }),
        ).rejects.toMatchObject({ code: "TURN_IN_PROGRESS" });
        // The old unique index covered both sources. A chat with this ID
        // can now run alongside the original pending job.
        const chat = {
          ...turn("pending"),
          holdId: "chat",
          trigger: "submit-message" as const,
        };
        await ledger.admit(chat);
        await ledger.release(chat);
        await ledger.markLiable(turn("pending"), 60_000);
        expect(await ledger.settle({ ...turn("pending"), credits: 5 })).toEqual(
          { status: "settled" },
        );
        expect(await ledger.settle({ ...turn("liable"), credits: 3 })).toEqual({
          status: "settled",
        });
        expect(await ledger.budget("team")).toMatchObject({ used: 15 });
        await expect(
          ledger.admit({ ...turn("settled"), holdId: "retry" }),
        ).rejects.toMatchObject({ code: "TURN_SETTLED" });
        expect(
          await ledger.pruneHistory({ before: new Date(Date.now() + 1000) }),
        ).toEqual({ pruned: 4 });
        for (const id of ["settled", "pending", "liable", "old-a", "old-b"]) {
          await expect(
            ledger.admit({ ...turn(id), holdId: "retry" }),
          ).rejects.toMatchObject({ code: "TURN_SETTLED" });
        }
        await expect(
          ledger.admit({ ...turn("old-a"), trigger: "submit-message" }),
        ).rejects.toMatchObject({ code: "TURN_SETTLED" });
        for (const trigger of ["generate", "submit-message"] as const) {
          expect(
            await ledger.getOperation({ ...turn("old-a"), trigger }),
          ).toEqual({
            status: "settled",
            attemptId: "old-a",
            pruned: true,
          });
        }
        expect(
          await ledger.getOperation({
            ...turn("old-a"),
            trigger: "regenerate-message",
          }),
        ).toBeNull();
        expect(await ledger.budget("team")).toMatchObject({ used: 15 });
      } finally {
        await close();
      }
    });
  },
);

it.each(["sqlite", "postgresql"] as const)(
  "checks Drizzle %s database defaults and explicit versions",
  async (provider) => {
    const { relations } = await importDrizzleSchema(provider);
    const sqlite = new Database(":memory:");
    const pg = provider === "postgresql" ? new PGlite() : undefined;
    const db = pg
      ? pgDrizzle({ client: pg, relations })
      : sqliteDrizzle({ client: sqlite, relations });
    const client = AgentUsage.client(drizzleAdapter({ db, provider }));
    const execute = async (statement: string) =>
      pg ? pg.exec(statement) : sqlite.exec(statement);
    try {
      await execute(
        `CREATE TABLE private_dimah_agent_usage_settings ("key" text primary key, "value" text not null default '1.0.0')`,
      );
      await expect(client.version()).rejects.toThrow("differs");
      await execute("DROP TABLE private_dimah_agent_usage_settings");
      await execute(
        `CREATE TABLE private_dimah_agent_usage_settings ("key" text primary key, "value" text not null default '${USAGE_SCHEMA_VERSION}')`,
      );
      expect(await client.version()).toBe(USAGE_SCHEMA_VERSION);
      await execute(
        "INSERT INTO private_dimah_agent_usage_settings VALUES ('version','1.0.0')",
      );
      await expect(client.version()).rejects.toThrow("differs");
    } finally {
      sqlite.close();
      await pg?.close();
    }
  },
);
