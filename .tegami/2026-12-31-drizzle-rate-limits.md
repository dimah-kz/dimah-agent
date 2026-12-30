---
packages:
  "@dimah-agent/rate-limit": minor
---

### Share PostgreSQL request limits with Drizzle

`@dimah-agent/rate-limit/drizzle` exports `drizzleRateLimitStore` and
`rateLimitTable` for Drizzle Kit migrations. The store uses the same
counters as Kysely, so active windows survive a switch between adapters.
