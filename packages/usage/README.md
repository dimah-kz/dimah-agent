# @dimah-agent/usage

Give chat and background jobs a shared credit limit in
[dimah-agent](https://agent.dimah.dev/docs). The plugin reserves credits
in your PostgreSQL or SQLite database before the model runs. You set the
limit and decide how much each token costs.

Suppose a customer has 100 credits left. A message and a background job
arrive together, each asking to reserve 80. The first reservation leaves
20 available. The other request stops with `402 QUOTA_EXCEEDED` before
it reaches the provider.

[Setup guide](https://agent.dimah.dev/docs/usage) · [Database adapters](https://agent.dimah.dev/docs/usage/schema) · [Usage history](https://agent.dimah.dev/docs/usage/history)

## Install

Start with a [working agent](https://agent.dimah.dev/docs/quickstart) on
Node.js 24 or later. Keep `@dimah-agent/server` and `@dimah-agent/usage`
on the same version.

```bash
npm i @dimah-agent/usage
```

[Create the tables](https://agent.dimah.dev/docs/usage/schema) with
Drizzle, Prisma, or Kysely. The example below uses an existing Drizzle
connection to PostgreSQL. With SQLite, use `provider: "sqlite"` and enable
foreign keys on every connection.

Existing installations need [schema 1.2.0](https://agent.dimah.dev/docs/usage/schema#upgrade-to-120)
before serving traffic, including apps that omit concurrency limits.

## Give each user 10,000 credits per month

Create `lib/credits.ts`. Each request reserves 200 credits from the user's
budget. The month in the budget ID changes on the first day of each UTC
month, so a new month starts with a fresh allowance.

```ts
import { AgentUsage, usage } from "@dimah-agent/usage";
import { drizzleAdapter } from "@dimah-agent/usage/adapters/drizzle";
import { db } from "./db";

const client = AgentUsage.client(
  drizzleAdapter({ db, provider: "postgresql" }),
);

export function monthBudget(userId: string) {
  const month = new Date().toISOString().slice(0, 7);
  return `month:${month}:${userId}`;
}

export const credits = usage({
  client,
  quote: ({ subject }) => ({
    hold: 200,
    budgets: [{ id: monthBudget(subject.id), limit: 10000 }],
  }),
  toCredits: ({ usage }) =>
    (usage.inputTokens ?? 0) + 4 * (usage.outputTokens ?? 0),
  canReadBudget: ({ subject, id }) => id === monthBudget(subject.id),
});
```

Add `credits` to the same server instance that handles chat and jobs.
This is the [quickstart](https://agent.dimah.dev/docs/quickstart#define-the-agent)
with the plugin enabled.

```ts
// lib/agents.ts
import { openai } from "@ai-sdk/openai";
import { dimahAgent } from "@dimah-agent/server";
import { auth } from "@/lib/auth";
import { credits } from "./credits";

export const agents = dimahAgent({
  async resolveSubject({ request }) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session ? { id: session.user.id } : null;
  },
  agents: {
    support: {
      model: openai("gpt-4.1-mini"),
      instructions: "Help with support tickets. Keep replies brief.",
    },
  },
  plugins: [credits],
});
```

If the database is unavailable, the server stops the request
with `STORE_UNAVAILABLE`. If a budget has too few credits, the server
returns `QUOTA_EXCEEDED`.

## Limit simultaneous turns

Add `maxOpenHolds` to each budget in `quote` to allow two open turns per
user and ten across the team.

```ts
const budgets = [
  { id: monthBudget(userId), limit: 10000, maxOpenHolds: 2 },
  { id: teamBudgetId, limit: 100000, maxOpenHolds: 10 },
];
```

Chat and jobs reserve a slot and credits in every budget together. If a
budget has enough credits but no free slot, the server returns
`429 TOO_MANY_OPEN_HOLDS`. Wait for a hold to close, then retry with
the same key. Set the [cap](https://agent.dimah.dev/docs/usage/quote#limit-simultaneous-turns)
on every quote that needs it. Uncapped turns still count while open.

## Check the first charge

In this example, `toCredits` charges one credit per input token and four
per output token. A reply with 60 input tokens and 20 output tokens costs
`60 + 4 × 20 = 140` credits.

| Stage                            | Credits in use | Credits available |
| -------------------------------- | -------------: | ----------------: |
| Start of the month               |              0 |            10,000 |
| While the reply streams          |            200 |             9,800 |
| After the provider reports usage |            140 |             9,860 |

**The hold is an estimate.** If the reply costs 250 credits, the plugin
records all 250, even if the charge exceeds the budget. A successful turn
with no reported token counts costs the full hold by default. See
[pricing](https://agent.dimah.dev/docs/usage/quote) for missing counts
and turns that use more than one model.

Read the balance on the server after checking the caller's access.

```ts
import { agents } from "@/lib/agents";
import { monthBudget } from "@/lib/credits";

const balance = await agents.usage.budget({ id: monthBudget(userId) });
```

The optional [HTTP endpoint](https://agent.dimah.dev/docs/usage/budgets#read-over-http)
uses `canReadBudget`. In this example, users can only read their own
current month's balance. Server methods skip that check.

## Review a shared budget

To see one team member's use of the `support` agent, pass the same
filters to the report and the first page of attempts.

```ts
const filters = { budgetId: teamBudgetId, agent: "support", subjectId: userId };
const report = await agents.usage.summary(filters);
const page = await agents.usage.listHolds({ ...filters, limit: 50 });
```

Omit either filter to widen the report. Both methods read
[retained history](https://agent.dimah.dev/docs/usage/history#summarize-a-budget).
Use `budget` for the balance, which includes charges from pruned attempts.

Check `overHoldCount` and `overHoldCredits` to see how often charges
exceed reservations and by how much. The [same report](https://agent.dimah.dev/docs/usage/history#check-your-hold-size)
includes `expiredLiableCount` and `expiredLiableCredits` for holds kept at expiry.

To compare all members in one pass, [break down the budget](https://agent.dimah.dev/docs/usage/history#break-down-a-shared-budget)
by subject. Each group has a `key` and the same fields as `total`.

```ts
const { total, groups } = await agents.usage.breakdown({
  budgetId: teamBudgetId,
  by: "subjectId",
});
```

Use `by: "agent"` to compare agents or `by: "source"` to compare chat
and background jobs. Groups with the most settled credits come first.

The SQL adapters can aggregate reports directly in the database. With
Prisma on PostgreSQL, [set `reportSchema`](https://agent.dimah.dev/docs/usage/schema#prisma)
to match the client schema to enable this optimization.

## Stop before another model step

Set `stopWhen: ({ spentCredits, heldCredits }) => spentCredits >= heldCredits`
in `usage()` to [stop a tool loop](https://agent.dimah.dev/docs/usage/quote#stop-before-another-model-step)
when completed work reaches the hold. This can run `toCredits` multiple
times. Keep pricing free of side effects. A single step can exceed the
hold and the ledger settles the full reported charge.

## Schedule cleanup

Run `agents.usage.releaseExpired()` from a recurring server job. If a
worker stops during setup, cleanup refunds the expired reservation.
Once a model or tool may have run, cleanup keeps the full amount of an
expired hold. [Choose timeouts](https://agent.dimah.dev/docs/usage/budgets#clean-up-expired-holds)
that leave enough time to finish and record the charge.

If a recovery worker needs longer, call
[`agents.usage.deferExpiry({ id, until })`](https://agent.dimah.dev/docs/usage/holds#give-one-attempt-more-time)
with the exact attempt ID and a future date. Only that liable hold keeps
its reservation and slot for longer. Other expired holds can still close.

## Handle retries and failed writes

- [Retry the same operation](https://agent.dimah.dev/docs/usage/holds) with the original operation ID or job key. Save the generated text in your app so you can return it when you receive `TURN_SETTLED`.
- [Look up an operation](https://agent.dimah.dev/docs/usage/history#find-an-operation) with `agents.usage.getOperation` when you have the job key or message ID and need the original attempt ID.
- [Find an attempt](https://agent.dimah.dev/docs/usage/history#find-an-attempt) by its `attemptId` to see the reservation, status, and final charge.
- [Recover a failed settlement](https://agent.dimah.dev/docs/usage/holds#recover-a-failed-settlement) by saving the details from `onSettlementFailure` and calling `agents.usage.recoverSettlement` before cleanup closes the hold.
