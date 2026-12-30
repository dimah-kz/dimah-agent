---
packages:
  "@dimah-agent/rate-limit": minor
---

### Limit requests across chat and background jobs

Install `@dimah-agent/rate-limit` alongside the server to check user and team windows in one transaction. A full window returns `429 RATE_LIMITED` with `Retry-After`. Jobs receive `retryAfterSeconds`.

- **Setup.** Run `createRateLimitTable(db)` in an app migration before using `kyselyRateLimitStore(db)` with PostgreSQL or SQLite.
- **Tests.** Use `createMemoryRateLimitStore()` from `@dimah-agent/rate-limit/testing` for one process.
