# Architecture

Settled product shape for dimah-agent. Read this before adding a package, a table, an endpoint, or a feature. Continue design in the Open section of this file. Do not invent a decision that is listed there, and do not reopen a settled one unless the code proved it wrong.

dimah-s3 and Better Auth are the reference for taste: one server instance, `handler` for HTTP, `api` for in-process calls, plugins for optional product behavior, schema in the app's database, stable error codes, policy left in the app.

## What this is

The server backend for named agents in an app. The AI SDK runs the model call, the tool loop, and the browser chat. This library is the door in front of that turn: the browser sends an agent name, and the server owns the model, the tools, and whether the turn starts.

The app keeps its users, its plans, its provider keys, and its database.

Two things stay wrong when an app writes the route by hand:

1. A balance is checked, then the model is called. Two overlapping requests both pass and both spend.
2. One route filters tools. The next route, or a later `prepareStep`, shows the model a tool the plan did not allow.

That is worth a library because the AI SDK already is the primitive, the way the AWS SDK is the primitive under dimah-s3. The repeated work is the app backend around it. A helper beside `streamText` gets skipped by the next route and by the next background job.

## What to use, and not rebuild

| Concern                                            | Use                                                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Model call, tool loop, UI message stream           | `ai` (AI SDK 7): `streamText`, `generateText`, `usage`, the UI message stream                                                              |
| MCP client and tool schemas                        | `@ai-sdk/mcp`                                                                                                                              |
| Browser chat                                       | `useChat` with `DefaultChatTransport` pointed at this library's URL                                                                        |
| Login and orgs                                     | The app. `resolveSubject` reads the session. Better Auth is the expected example, not a dependency.                                        |
| This product is itself an MCP server               | `@better-auth/mcp`. Out of scope.                                                                                                          |
| Traces                                             | AI SDK telemetry, or Langfuse. A trace is not a ledger.                                                                                    |
| Boolean plan features ("this org has agents")      | The app reads entitlements in `authorize` for agent access and in `policy` for tools. `@byo-oss/entitlements` can sit beside this library. |
| Shared gateway for many products and coding agents | LiteLLM, as the source of truth for that deployment. This library is the in-app door, where the user id lives in the app database.         |
| Usage tables                                       | FumaDB, inside `@dimah-agent/usage` only. The app does not install `fumadb`.                                                               |

Do not depend on `mcp-usage-control`, OpenMeter, Overwatch, or `multi-tenant-mcp`. The usage rules below are the reservation idea those projects describe. Their stores are not this ledger.

Do not build an agent loop, a second chat protocol, an MCP client, an OAuth server, a price catalog, an entitlement or plan engine, per-tool holds, or human approval of tools (`needsApproval` is already in the AI SDK). A model price list rots monthly. The app passes `toCredits(totalUsage) → integer`. The library does not know Stripe.

## Shape

One instance, created once in the app.

```ts
export const agents = dimahAgent({
  async resolveSubject({ request }) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session ? { id: session.user.id } : null;
  },
  agents: {
    support: {
      model: openai("gpt-4.1-mini"),
      connect({ subject }) {
        // App opens MCP with the subject's credential and returns tools + close.
      },
      policy({ subject }) {
        // Allow-list of tool names for this plan.
      },
    },
  },
  plugins: [
    usage({
      client, // AgentUsage.client(adapter). The app does not install fumadb.
      quote({ subject, agent }) {
        return {
          hold: 200,
          budgets: [
            { id: monthBudget(subject.id), limit: plan.monthlyCredits },
          ],
        };
      },
      toCredits({ usage }) {
        return (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) * 4;
      },
      canReadBudget: ({ subject, id }) => id === monthBudget(subject.id),
    }),
  ],
});

// app/api/agent/[...path]/route.ts
export const POST = agents.handler;
export const GET = agents.handler;
```

- `handler(request) → Response`. better-call routes `POST {basePath}/:agent`. `basePath` defaults to `/api/agent`. The body must be `application/json` and at most `maxRequestBodySize` bytes (default 1 MiB). The endpoint sets `disableBody` and the handler reads the body itself. Messages are checked with the AI SDK `validateUIMessages`. The response is the AI SDK UI message stream, or a JSON error before any stream byte.
- `agents.routes` lists the routes the handler serves at runtime.
- `api.generate({ agent, subject, prompt, idempotencyKey })` is the in-process call for a job. It uses the same begin path as `handler`. A job must not fake a `Request` and must not call `streamText` on its own.
- The usage plugin exposes `recoverSettlement`, `deferExpiry`, `budget`, `releaseExpired`, `getOperation`, `getHold`, `listHolds`, `summary`, `breakdown` and `pruneHistory` in server code. Only `budget` has an HTTP route.
- The browser stays on `useChat`.

`connect` attaches the MCP credential. The library does not see a raw token and does not store one. `policy` returns the allow-list. The server deletes every other tool before the model call. `activeTools` alone is not enough: `prepareStep` can turn a tool back on in a later step. If the app supplies `prepareStep`, the server wraps it and intersects the allow-list on every step.

## Packages

Both plugins depend on the server. They can run independently or together.

```
@dimah-agent/server
        ↑
@dimah-agent/usage   (peer: server — the usage() plugin)
@dimah-agent/rate-limit (peer: server — the rateLimit() plugin)
```

| Package                   | Owns                                                                              | Created |
| ------------------------- | --------------------------------------------------------------------------------- | ------- |
| `@dimah-agent/server`     | `dimahAgent`, `handler`, `api.generate`, agents, tool allow-list, the plugin host | First   |
| `@dimah-agent/usage`      | `usage()`, the ledger, the FumaDB schema, budget reads, release of expired holds  | First   |
| `@dimah-agent/rate-limit` | `rateLimit()`, shared request windows and optional Kysely and Drizzle adapters    | Third   |
| `@dimah-agent/react`      | A browser surface `useChat` cannot cover                                          | Later   |
| `@dimah-agent/cli`        | A starter worth maintaining                                                       | Later   |
| Framework adapters        | A framework that cannot mount the `Response` from `handler`                       | Later   |
| Another plugin            | A repeated job that does not fit `connect`, `policy`, or `toCredits`              | Later   |

No `@dimah-agent/core` until a browser client and the server must share a protocol. No unscoped `dimah-agent` package. The workspace root stays private and is named `dimah-agent-workspace`, so it does not collide with a package name. pnpm cannot have two workspace packages with one name.

`@dimah-agent/usage` depends on `@dimah-agent/server` at the same release, the way `@dimah-s3/db` depends on `@dimah-s3/server`. Server does not import FumaDB, the usage plugin, React, or a framework.

The docs app is `apps/docs`: Next.js, Fumadocs, Takumi share images, and the same SEO and LLM routes as dimah-s3. Examples land when there is a call to show.

## Who owns what

| Concern            | Server                                    | Usage plugin                          | App                                    |
| ------------------ | ----------------------------------------- | ------------------------------------- | -------------------------------------- |
| Subject            | Calls `resolveSubject`                    | Reads the subject the server resolved | Session, via Better Auth or otherwise  |
| Model and provider | Holds the model the agent config passed   |                                       | Passes the model. Keys stay in the app |
| Tools              | Enforces the allow-list on every step     |                                       | `policy` returns the names             |
| MCP                | Calls `connect`, closes it on the way out |                                       | Builds the client                      |
| Credits            | Starts the model only after plugins allow | Reserves, marks liable, settles       | `toCredits`, budget ids, limits        |
| Tables             | None                                      | FumaDB schema                         | The database                           |

Without the usage plugin, a turn still requires a subject and a known agent, and the server still filters tools. There is no ledger. An app that charges installs `usage()`. That is the same split as an upload without `db()` in dimah-s3.

## Plugins

`plugins` is an array or a synchronous factory that returns one array at setup. A plugin may add hooks, error codes, methods, and HTTP endpoints. A plugin must not start the model. The server is the only place that calls `streamText` or `generateText`.

A plugin endpoint is created with `createAgentEndpoint`. Its path sits under `/{pluginId}/`, the same rule as dimah-s3. The router mounts it beside the turn route. The subject is resolved before the endpoint handler runs. `agents.routes` lists the turn route and every plugin route.

Admission plugins run inside the one begin path, before the provider is called. An observe-only plugin must not be able to skip admission.

`usage` is the first plugin and it lives in this repo. Write it against the host hooks so the slot is real. Do not publish a third-party plugin SDK (`definePlugin` for packages outside this repo) until a plugin outside this repo needs it. dimah-s3 grew that SDK after `db()` existed.

## Usage plugin

Settled rules.

- Reserve every budget for the turn in one transaction, or reserve none.
- A hold is `pending`, then `liable` immediately before the provider is called, then `settled` or `released`.
- Settle from the end event's `usage`, which in AI SDK 7.1 is the sum of every step. `totalUsage` is the deprecated alias of that same sum. `toCredits` turns it into an integer.
- A pending hold expires by releasing. A liable hold expires by keeping the full amount. A crash after the provider accepted the call is not a refund.
- The chat id is not a key: one chat has many turns. A body with no user message id is denied, otherwise every retry spends again.
- A storage error denies the turn. It never allows one.
- The app does not install `fumadb`. `@dimah-agent/usage` owns the schema and ships the Drizzle, Prisma, and Kysely adapters, the way `@dimah-s3/db` does.
- FumaDB defines the tables and runs the transaction. The reserve write is a conditional increment in that transaction: `used` increases by `hold` only when `used <= limit - hold`. A generic upsert is not that write.
- Each budget is charged the full hold. Budgets are not a split of one sum.
- A replay of `submit-message` or `generate` against a settled hold is `TURN_SETTLED`. A new `regenerate-message` operation after settlement reserves again. A hold that is still `pending` or `liable` is `TURN_IN_PROGRESS`. A `released` hold may be reserved again.
- The user message id is the `id` of the last `user` message in `messages`. `body.id` is the chat id. The top-level `messageId` is unset on a normal send.
- `connect` runs after reserve. A `connect` failure releases a hold that is still `pending`. An abort settles from the finished steps when those steps reported tokens. An abort with no finished step keeps the hold until `releaseExpired` keeps the full amount.
- Settlement writes `used = used - reserved + actual`, even when `actual` is greater than the hold or the result passes `limit`.
- HTTP: `SUBJECT_REQUIRED` 401, `AGENT_UNKNOWN` 404, `ROUTE_NOT_FOUND` 404, `MESSAGE_ID_REQUIRED` 400, `INVALID_BODY` 400, `REQUEST_TOO_LARGE` 413, `UNSUPPORTED_MEDIA_TYPE` 415, `QUOTA_EXCEEDED` 402, `TURN_IN_PROGRESS` 409, `TURN_SETTLED` 409, `STORE_UNAVAILABLE` 503.
- The first database is Postgres. SQLite uses the same conditional increment; tests cover both through Drizzle and Kysely. An in-memory ledger exists for tests of the race. Do not promise MySQL until that increment is correct there.

The app schedules `agents.usage.releaseExpired()`. It refunds expired pending holds and settles expired liable holds at the reserved amount. Each attempt stores its own deadline when it enters a state.

### Usage schema

The first release targets schema `1.1.0`. Keep the schema version independent of the npm version. Test future migrations with open holds and settled retries.

- Use the `dimah_agent_usage_` prefix for SQL tables, constraints and indexes. Credit columns end in `_credits` and use `bigint`. All credit amounts exposed to the app, including aggregate balances, must fit a nonnegative JavaScript safe integer.
- The hold ID is the server's per-attempt ID. The unique indexes on the operation and on the source message with `active` allow one open hold (`TRUE`) and any number of closed attempts (`NULL`). Acquire the key before checking settled history. Clear it atomically with settlement or release.
- Store the amount once on the hold. Each link references both parents and records the budget limit at admission. Check the link count against `budget_count` before changing any balances. Acquire budget locks in the same order during reservation and settlement.
- A new quote can change a budget's limit. It cannot change an earlier hold's recorded limit. Missing token counts stay null, and `close_reason` distinguishes a provider report, a pre-provider release and expiry.
- Budget IDs are global to a ledger. The app scopes them to a tenant and time window as needed. Usage keys are nonblank, well-formed Unicode strings of up to 255 UTF-16 code units without NUL. Keep the original value across adapters.

### Turn controls and retained history

- Assign the attempt ID before admission and return it on job results, chat headers and turn errors. Report server errors by phase, including asynchronous settlement and cleanup. An error reporter cannot block execution.
- Reject browser system messages. The app can rebuild trusted history in `prepareMessages` while preserving the original last user ID. Revalidate before reservation.
- Apply `maxOutputTokens` per step and `timeoutMs` across the AI SDK call, combined with caller cancellation. Settle completed steps with reported usage when either entry point stops early.
- Record the configured model and provider, app rate version, bounded string metadata and reported cache and reasoning tokens. Pass the quoted pricing version to settlement. App callbacks own prices. Keep chat content out of the ledger.
- Index history by creation time and attempt ID, including budget membership. Report only retained attempts. The balance remains authoritative.
- Pruning is explicit, bounded and based on close time. Remove links and closed attempts together and keep one durable replay key per distinct settled turn. Check live history before compact keys so a concurrent prune cannot allow a second charge.

## Build

When a package is added, follow the dimah-s3 library setup already in `tooling/`: tsdown for the JavaScript, `tsc` for declarations, then `tooling/tsdown-config/dts-extensions.mjs` so relative imports in `.d.ts` files carry `.js` extensions.

## Later

Build in this order. Do not start a later row while the row above does not work.

1. `@dimah-agent/server` and `@dimah-agent/usage`.
2. The docs app, then examples, after a real call exists.
3. Another plugin, when a job repeats and does not fit `connect`, `policy`, or `toCredits`.
4. React, a CLI, or framework adapters, when the trigger in the package table is true.

## Implemented decisions

### Open holds per budget

- An optional `maxOpenHolds` on each quoted budget limits pending and liable attempts across agents, subjects, chats and jobs using that exact ID. The app supplies each turn's policy. Omitting the cap skips the check for that turn. All open holds count, including uncapped ones and expired attempts awaiting cleanup.
- Reserve one slot per budget with the credit increment. Roll back the entire turn on a denial. Preserve existing replay errors. A full budget with sufficient credits returns retryable `429 TOO_MANY_OPEN_HOLDS` before connecting tools. Only the transaction closing a hold frees its slots, even if the credit adjustment is zero.
- Schema `1.2.0` keeps an open count and last admitted cap on each budget, and the original cap on each link. Backfill counts from live memberships on upgrade. Keep admission independent of history size. Limit counts to the positive range of a SQL integer, with zero open holds allowed.

### Shared budget reporting

- `summary` and `listHolds` accept optional exact `agent` and `subjectId` filters. Combine them with the admission time window and budget membership. A summary still requires one budget. Only the list accepts a status and pagination.
- Use the same retained attempts for totals and pages. Advance internal scans across batches with no matches and resume public pages after the last returned attempt. Filters leave balances, admission and access checks unchanged.
- `breakdown` takes the same filters as `summary` and groups one budget by `agent`, `subjectId` or `source` (chat or job). Compute the total and all group summaries in the same pass over retained attempts. Order groups by settled credits, then reserved credits, both descending, then exact key ascending.

### Operation lookup

- When a worker loses the result of a turn, `agents.usage.getOperation` looks up the open or settled attempt by subject ID, agent, trigger and operation ID. A released attempt leaves the key free. A different operation on the same message has its own key.
- Read live holds before compact replay keys, just as admission does. Return the attempt ID and status even after pruning. Keep lookup server-only and advisory. Admission still enforces retries atomically.

### Access and pricing for 0.1.0

- Both entry points call the optional per-agent `authorize` after input validation and before history preparation, admission and tool setup. Only `true` admits a caller when the check is present. Denial is `403 AGENT_FORBIDDEN`. The app owns the rule.
- `prepareStep` can narrow the agent's per-step output ceiling. Model changes preserve that ceiling.
- `settle` and `toCredits` receive ordered `steps` with the SDK's step number, model, provider and usage. Keep the aggregate, configured model and price version on the hold. Price all steps in one callback and settle once. No new table.
- A successful turn missing both token totals settles at the quoted hold unless `unreportedUsage: "toCredits"` delegates to the app. A reported zero or partial total goes to `toCredits`. An interrupted turn without reported counts stays liable until expiry.
- Job names follow the registered agent keys. A plugin factory receives the agent names and allows TypeScript to infer the resolved subject in nested plugin calls. Existing plugin arrays remain supported.

### Operation identity and settlement for 0.1.0

- A message can have a submit, multiple regenerations and trusted continuations. Deduplicate each by subject, agent, trigger and operation ID, including after pruning. Serialize active operations on the same source message. A job and a chat can use the same ID. Each attempt still has its own ID.
- A submit uses the last user ID. A regeneration uses an explicit operation ID or the target assistant ID. The app supplies trusted continuation history and a stable operation ID through `prepareMessages`. Browser approval data alone cannot authorize tool execution. Keep the AI SDK approval protocol.
- The server resolves typed HTTP context after authentication. Jobs pass equivalent trusted context. Keep it out of the database unless the app explicitly selects metadata.
- Mark liability before entering the SDK, but release failed setup if no model call or approved tool execution started. Once work starts, keep the conservative interruption rules.
- Detect late settlements. Report expiry and allow trusted server code to recover a failed charge by exact attempt ID without calling a model. Keep expiry final and make duplicate recovery harmless.
- Upgrade development schema 1.0.0 to 1.1.0 without losing open holds, balances or replay keys. Old compact keys lost the source, so guard both submit and job retries. Verify database versions on each adapter.
- The ledger and its write types are internal. Ship the in-memory implementation only under `@dimah-agent/usage/testing`. Documented app hooks are public. Keep storage extension points private until a real third-party integration needs them.

### AI SDK integration for 0.1.0

- Use the SDK's UI validators, final-step completion checks and model history validation. Keep ownership and approval verification in the app. Apply the connected tools' schemas and output converters to verified continuations.
- Filter the actual tool set with `filterActiveTools` and intersect every step with that set. An undefined list would grant every tool in the SDK. Reject malformed app policies.
- Let the SDK enforce provider retry and tool concurrency limits. Compose additional `stopWhen` conditions with the server's step ceiling.
- Accept `Output` specifications only from jobs. The SDK validates structured results. Keep the existing text result and settle any reported work even if output validation fails.
- Use SDK UI stream callbacks for opt-in assistant message persistence. Reuse only verified assistant IDs. Keep saved chat data in the app and separate from usage accounting.
- Preserve missing token counts when a turn stops early. SDK `tokenUsage()` totals normalize missing counts to zero. Retain the shared abort signal so jobs can identify a timeout even when a provider throws a generic cancellation error.

### HTTP route matching for 0.1.0

- Delegate HTTP dispatch, query and body parsing, validation, context and responses to better-call. Keep the byte cap before body parsing and the chat body's `disableBody` setting.
- Keep rou3 on the same compatible line as better-call. Use it for plugin POST overlap checks and method lookup until [better-call#266](https://github.com/better-auth/better-call/issues/266) provides that API. The lookup must never execute handlers or read the request body.
- Derive parameter types from better-call's `InferParam`. Normalize named modifiers for inference only until [better-call#267](https://github.com/better-auth/better-call/issues/267) is resolved. Leave registered patterns intact.

### Turn reliability and controls for 0.5.0

- Complete all admission checks before one exclusive commitAdmission hook marks a reservation liable. Never detach a write from cleanup. A timed-out connection can only close, never reach policy or the SDK. Keep the existing SDK timeout separate from the optional setup deadline.
- Jobs may save a validated result in app storage before settlement. Saving cannot waive the charge. The app reads results by operation identity and checks getOperation on retry. Never save generated content in usage.
- Request frequency is independent of credit cost and concurrency. The same user and organization limits apply to chat and jobs even without a ledger. A separate rate-limit plugin checks all windows atomically using the app's Kysely database, with a test-only memory store. Keep the server database-free and the usage schema unchanged.
- Limit expiry work across both states. Report retained usage by configured model, provider or UTC admission bucket without guessing per-step prices. Preserve missing fields and exact admission identity.

### Tool access, cost controls and reports for 0.6.0

- Give `connect` and `policy` the same source, trigger and operation identity as admission. Keep authorization before trusted history. Only expose the final continuation key to tool setup.
- Provide a server testing entry that exercises the real handler and job path with AI SDK test models.
- Opt in to a usage stop condition for completed steps. Only opt-in pricing functions may be called for intermediate estimates. The SDK owns loop termination. A step can exceed a quote and incurred usage still settles once.
- Aggregate retained history in the database with bound filters, preserving nulls, safe integers, UTC groups and exact membership. Keep the memory implementation as a reference. No new schema or endpoint.
- Demonstrate job recovery, narrower tool access, shared rate limits and credit changes in the local Next.js app.

### Turn outcomes, tool calls and usage accuracy

- Keep SDK usage independent of app callbacks and give each settlement hook its own totals and step metrics. Preserve partial reports, provider details and the SDK step getters.
- Report the SDK finish reason, loop outcome, completed step count and all matching stop conditions on jobs, saved results and server-side chat completion. Keep the SDK in charge of evaluating conditions once. Keep the UI stream unchanged.
- Apply optional total and per-name execution caps from policy to one attempt. Count local executions, including approved calls and MCP, before dispatch. A failed call consumes its slot. Exhausted tools leave the next step's allow-list. A parallel excess call becomes a tool error and ends the loop at the next SDK stop check. Reject limits on tools the server cannot execute.
- Report settlement excess above individual holds and credits kept after liable expiry in summaries and groups, using existing retained attempts and the existing schema.

### Job recovery, client errors and shared counters

- Give `onResult` a structured clone of the validated job result. Failure to copy or persist it still settles reported usage. After a successful job, classify settlement failures as non-retryable `SETTLEMENT_FAILED` and keep the original cause for server diagnostics. An earlier error takes priority.
- Let a trusted worker extend one liable attempt's deadline with `deferExpiry`. Keep the credits and open slot. Check state and deadline on both the extension and the expiry write. The app owns the recovery queue and its deadline.
- Decode pre-stream transport errors through the dependency-free `@dimah-agent/server/client` entry. Leave display and retry decisions to the app.
- The optional Drizzle PostgreSQL store and Kysely store share the same counters and transaction rules. The app runs migrations. Drizzle Kit can read the exported table definition directly.

### Job-only agents, step routing and tool receipts

- Setting `chat: false` excludes a name from both HTTP lookup and method discovery. Keep the complete registry for jobs and plugin factories. Authentication and unknown-name responses follow the existing HTTP path.
- Pass the final read-only turn identity and the generation signal as a second argument to `prepareStep`. Keep app context out of SDK messages and provider options. Holds identify the configured model. Step metrics identify the SDK request, which can differ from a provider's internal fallback.
- Await local tool callbacks after approval and slot reservation. A failed start prevents dispatch. An end callback cannot change the result. Keep streamed results in the SDK. Expose execution timing and outcome without arguments, results or raw tool errors.
- Derive the receipt key from the operation identity, tool name and SDK call ID. The app owns the write, transactional deduplication and any business key spanning different calls. Store no receipts in the usage ledger.

## Open

No pending design decisions.
