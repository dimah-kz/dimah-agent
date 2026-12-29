# @dimah-agent/usage

The [dimah-agent usage plugin](https://agent.dimah.dev/docs/usage) lets chat
and background jobs share a credit budget. If both need 80 credits and the
user has 100 left, only one can reserve its credits at a time.

The plugin reserves credits in your database before the model runs.
Your app sets the limits and converts token usage from the Vercel AI SDK
into the final charge.

```bash
npm i @dimah-agent/server @dimah-agent/usage ai@^7.1.15
```

Keep both `@dimah-agent` packages on the same version. [Create the tables](https://agent.dimah.dev/docs/usage/schema)
in PostgreSQL or SQLite using Drizzle, Prisma, or Kysely.

The current schema is `1.1.0`. Keep the four `dimah_agent_usage_*` tables
and FumaDB's settings table together. Enable foreign keys on every SQLite
connection.

## Set a monthly limit

```ts
import { dimahAgent } from "@dimah-agent/server";
import { AgentUsage, usage } from "@dimah-agent/usage";
import { drizzleAdapter } from "@dimah-agent/usage/adapters/drizzle";

const client = AgentUsage.client(
  drizzleAdapter({ db, provider: "postgresql" }),
);

function monthBudget(userId: string) {
  const month = new Date().toISOString().slice(0, 7);
  return `month:${month}:${userId}`;
}

export const agents = dimahAgent({
  resolveSubject,
  agents: { support: { model } },
  plugins: [
    usage({
      client,
      quote: ({ subject }) => ({
        hold: 200,
        pricingVersion: "support-v1",
        budgets: [{ id: monthBudget(subject.id), limit: 10000 }],
      }),
      toCredits: ({ usage }) =>
        (usage.inputTokens ?? 0) + 4 * (usage.outputTokens ?? 0),
      canReadBudget: ({ subject, id }) => id === monthBudget(subject.id),
    }),
  ],
});
```

Pass your Drizzle instance, session lookup, and model. This example starts a
new budget each UTC month. If any budget cannot cover the full hold, the
server rejects the turn before calling the provider.

## Calculate the final charge

A turn with 60 input tokens and 20 output tokens costs 140 credits at the
example rates. The plugin replaces the 200-credit hold with 140 and returns
60 to the available balance. If the turn costs more than the hold, it records
the full charge even when that takes the budget past its limit.

For [multi-model pricing](https://agent.dimah.dev/docs/usage/quote),
`toCredits` receives ordered `steps` with the provider, model ID and usage
of each completed step. The top-level `usage` remains the turn total.

When a successful turn reports neither input nor output tokens, the
plugin settles at the quoted hold by default. Set
`unreportedUsage: "toCredits"` to price that case yourself. An explicit
zero counts as a report. An interrupted turn with no counts stays liable
until cleanup.

## Storage and IDs

Use stable, nonblank IDs of at most 255 UTF-16 code units, including any
tenant and period prefixes. Pass exactly one store to `usage()`. Use
`client` for a database or `ledger: createMemoryLedger()` for tests.
Import `createMemoryLedger` from `@dimah-agent/usage/testing`.

## Read balances and clean up holds

`agents.usage.budget({ id })` reads a balance in server code. The optional
`GET /api/agent/usage/budget?id=…` route checks `canReadBudget`.

Schedule `agents.usage.releaseExpired()` to refund expired pending holds and
keep the full amount for expired liable holds. See [holds and retries](https://agent.dimah.dev/docs/usage/holds).

## Recover a failed charge

Use [`onSettlementFailure`](https://agent.dimah.dev/docs/usage/holds#recover-a-failed-settlement) to persist a failed charge in your app. A trusted
worker can call `agents.usage.recoverSettlement` with that attempt's ID,
credits and token counts. A second recovery leaves the charge unchanged.
Cleanup decisions are final.

## Inspect usage on the server

```ts
const hold = await agents.usage.getHold({ id: attemptId });
const page = await agents.usage.listHolds({ budgetId, status: "liable" });
const summary = await agents.usage.summary({ budgetId, from, to });
```

These server methods skip `canReadBudget`. Check access before sharing data.
[`pruneHistory`](https://agent.dimah.dev/docs/usage/history) removes closed
attempt details on request and keeps settled replay keys and balances intact.
