---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Continue API development on 0.x

Version `0.4.0` has the same API as the premature `1.0.0` release. If you installed `1.0.0`, switch each installed `@dimah-agent` package to `0.4.0` to receive future updates on the development line. Keep the two packages at matching versions.

Upgrading from `0.3.0` adds `maxOpenHolds` to limit simultaneous turns per budget and `agents.usage.breakdown()` to compare usage by agent, subject or source.

#### Breaking changes

- **Database.** Upgrade to [usage schema 1.2.0](https://agent.dimah.dev/docs/usage/schema#upgrade-to-120) before serving traffic, even without a cap. Kysely's `migrate(client)` counts open holds. Include the documented backfill in Drizzle and Prisma migrations. Skip this step if you already migrated for `1.0.0`.
- **Types.** Include `openHolds` and `maxOpenHolds` in manually constructed `BudgetSnapshot` values. Handle `TOO_MANY_OPEN_HOLDS` in exhaustive usage error handlers.
