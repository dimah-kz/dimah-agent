---
packages:
  "@dimah-agent/usage": major
---

### Limit simultaneous turns on each budget

Set `maxOpenHolds` on a budget in `quote` to cap pending and liable turns across chat, jobs and server instances. If credits are available but all slots are taken, the server returns retryable `429 TOO_MANY_OPEN_HOLDS` before tools or the model start.

- **Balances.** `agents.usage.budget()` returns `openHolds` and the last admitted `maxOpenHolds`. Uncapped turns still count while open.
- **Cleanup.** Settlement, release and expiry cleanup each free the slot when they close the hold.

#### Breaking changes

- **Database.** Upgrade to [usage schema 1.2.0](https://agent.dimah.dev/docs/usage/schema#upgrade-to-120) before serving traffic, even without a cap. Kysely's `migrate(client)` counts existing open holds. Include the documented backfill in Drizzle and Prisma migrations.
- **Types.** Include `openHolds` and `maxOpenHolds` in manually constructed `BudgetSnapshot` values. Handle `TOO_MANY_OPEN_HOLDS` in exhaustive usage error handlers.
