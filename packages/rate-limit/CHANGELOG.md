## @dimah-agent/rate-limit@0.8.0

### Share PostgreSQL request limits with Drizzle

`@dimah-agent/rate-limit/drizzle` exports `drizzleRateLimitStore` and
`rateLimitTable` for Drizzle Kit migrations. The store uses the same
counters as Kysely, so active windows survive a switch between adapters.

## @dimah-agent/rate-limit@0.5.0

### Limit requests across chat and background jobs

Install `@dimah-agent/rate-limit` alongside the server to check user and team windows in one transaction. A full window returns `429 RATE_LIMITED` with `Retry-After`. Jobs receive `retryAfterSeconds`.

- **Setup.** Run `createRateLimitTable(db)` in an app migration before using `kyselyRateLimitStore(db)` with PostgreSQL or SQLite.
- **Tests.** Use `createMemoryRateLimitStore()` from `@dimah-agent/rate-limit/testing` for one process.
