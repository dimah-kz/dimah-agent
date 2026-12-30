# @dimah-agent/rate-limit

The rate limit plugin counts chat requests and background jobs in the same fixed time windows.

Use the same version of `@dimah-agent/server` and `@dimah-agent/rate-limit`.
Choose one store and create its table in an application migration.

## PostgreSQL with Drizzle

```bash
npm i @dimah-agent/rate-limit drizzle-orm@1.0.0-rc.6 pg
```

Re-export the counter table from the schema your Drizzle Kit configuration reads.

```ts
export { rateLimitTable } from "@dimah-agent/rate-limit/drizzle";
```

Generate and apply the migration, then use your existing Drizzle database.

```ts
import { drizzleRateLimitStore } from "@dimah-agent/rate-limit/drizzle";
import { db } from "./db";

export const store = drizzleRateLimitStore({ db, provider: "postgresql" });
```

Both adapters use the same `dimah_agent_rate_limit` table and primary key.
If Kysely already created the table, keep it and record it in your migration
history before applying further changes. Switching stores preserves active
windows when both connections resolve to the same PostgreSQL schema.

## PostgreSQL or SQLite with Kysely

```bash
npm i @dimah-agent/rate-limit kysely
```

Run this once in your app's migration.

```ts
import { createRateLimitTable } from "@dimah-agent/rate-limit/kysely";
import { db } from "./db";

await createRateLimitTable(db);
```

```ts
import { kyselyRateLimitStore } from "@dimah-agent/rate-limit/kysely";
import { db } from "./db";

export const store = kyselyRateLimitStore(db);
```

## Limit users and teams

Import the store you configured in `./limits`.

```ts
import { dimahAgent } from "@dimah-agent/server";
import { rateLimit } from "@dimah-agent/rate-limit";
import { store } from "./limits";

export const agents = dimahAgent({
  resolveSubject,
  agents: { support: { model } },
  plugins: (_config) => [
    rateLimit({
      store,
      rules: ({ subject }) => [
        { key: `user:${subject.id}`, limit: 20, windowMs: 60_000 },
        { key: `org:${subject.orgId}`, limit: 200, windowMs: 60_000 },
      ],
    }),
  ],
});
```

Your `resolveSubject` returns the signed-in user's ID and organization
ID. Pass the same trusted fields to [jobs](https://agent.dimah.dev/docs/generate).
All rules must pass in one transaction. If the team has reached 200
requests, the user's counter stays unchanged. A store failure stops the turn.

| Rule       | Meaning                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------- |
| `key`      | Exact shared scope. Include the tenant and agent name when their limits are independent. |
| `limit`    | Maximum accepted requests in this window.                                                |
| `windowMs` | Fixed window width in milliseconds, aligned to the Unix epoch.                           |

Return at least one rule. Use a unique combination of key and window
width in each request. Keys accept up to 255 UTF-16 code units and exclude
blank strings, NUL and malformed Unicode. Both numbers are positive integers
up to 2,147,483,647.

The table `dimah_agent_rate_limit` reuses one row per key and width.
Use stable keys and keep server clocks synchronized. A burst can use
two windows in quick succession across a boundary. A change to the
limit applies on the next request. Changing the width selects another counter.

## Retry a request

```ts
if (response.status === 429) {
  const wait = response.headers.get("Retry-After");
  if (wait !== null) showRetryDelay(Number(wait));
}
```

A full window returns `429 RATE_LIMITED` with the wait in whole seconds,
rounded up to the latest blocked reset. Jobs receive the same delay as
`error.retryAfterSeconds`. A later request might consume the available
capacity first. A storage error returns `503 RATE_LIMIT_STORE_UNAVAILABLE`.

## Combine limits with credits

Put `rateLimit()` before [`usage()`](https://agent.dimah.dev/docs/usage) to count every attempt
that passes the rate check, including retries denied by the ledger.
Place it after `usage()` to exempt ledger denials. A later rate denial
releases any pending hold. A successful rate check consumes its slot
even if tool setup or generation fails later.

The plugin works independently of credit tracking. Use
[`maxOpenHolds`](https://agent.dimah.dev/docs/usage/quote#limit-simultaneous-turns) for simultaneous
turns. Only `usage()` enforces durable operation IDs.

## Test a policy

```ts
import { createMemoryRateLimitStore } from "@dimah-agent/rate-limit/testing";

const store = createMemoryRateLimitStore();
```

Share the test store between server instances in one process. For other
databases, implement `RateLimitStore.consume(windows)`. Commit one increment
for each window and return `null` on success. On denial, roll back every
increment and return the latest blocked reset in Unix milliseconds.
Throw on storage failure.
