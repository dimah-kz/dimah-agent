## @dimah-agent/server@0.9.0

### Agents support private jobs, per-turn model routing and tool receipts

Set `chat: false` to keep an agent available to `api.generate` while its name returns `404 AGENT_UNKNOWN` in chat. `prepareStep(options, turn)` can choose a model using the authorized subject and app context for this attempt.

- **Tool receipts.** `onToolExecutionStart` and `onToolExecutionEnd` identify approved local calls and report their duration and outcome without exposing tool arguments or results.
- **Retries.** `toolReceiptKey` gives the tool the same key as the callbacks when an operation retries the same tool call.
- **Cancellation.** Cancelling during step preparation stops the selected model from starting.

### Breaking changes

- **Chat configuration.** Check for `false` before reading properties on `AgentDefinition.chat`.
- **Step callbacks.** Pass the turn as the second argument if you invoke `AgentDefinition.prepareStep` directly. Existing one-argument callback definitions still work.
- **Error reporting.** Include `toolStart` and `toolEnd` in exhaustive checks of `ErrorPhase`.

## @dimah-agent/server@0.8.0

### Read chat error codes and retry delays in the browser

`parseAgentError` from `@dimah-agent/server/client` decodes pre-stream
errors, including plugin codes, attempt IDs and retry delays. It returns
`undefined` when the transport has no valid error payload.

### Saved jobs keep their validated output and retry status

`api.generate` gives `onResult` a separate copy of the validated result.
Edits to nested objects and arrays leave the returned output intact.

### Breaking changes

- **Handle settlement failures by phase.** After a successful job, a failing settlement hook always produces non-retryable `SETTLEMENT_FAILED`, even when it throws an `AgentError`. Read the original error from `cause` or `onError`.
- **Use cloneable data with `onResult`.** The callback receives a structured clone. Custom class prototypes are lost and uncloneable values cause `RESULT_SAVE_FAILED`. Jobs without this callback skip cloning.

## @dimah-agent/server@0.7.0

### Limit tool executions and see why a turn ended

`policy` accepts `maxToolCalls` and `toolLimits` to cap server tool executions across a turn, including parallel calls and approved tools.

- **Turn details.** Jobs, `onResult` and `chat.onEnd` report the step count, finish reason, SDK loop outcome and matching stop conditions.
- **Usage isolation.** Changes to token counts in step callbacks or settlement observers leave other plugins' charges and job usage intact.
- **Hold accuracy.** `summary` and `breakdown` report excess charges above individual holds and credits kept at liable expiry on the existing schema.

## @dimah-agent/server@0.6.0

### Choose tools by turn and stop before another paid step

Use `source` and `trigger` in `connect` and `policy` to give the same agent different tools in chat and jobs. Both callbacks receive the final operation ID, user message ID and attempt ID.

- **Testing.** Import `createTestAgent` from `@dimah-agent/server/testing` to exercise the HTTP handler and job API with a local model.
- **Costs.** Set `usage({ stopWhen, ... })` to check estimated spend between steps. Opting in can call `toCredits` multiple times, so keep pricing free of side effects. Final settlement still covers the full reported usage.
- **Plugins.** Return `true` from `hooks.stopWhen` to stop the SDK loop after a completed step.
- **Reports.** The SQL adapters can aggregate retained usage in the database with the existing tables. For Prisma on PostgreSQL, pass the client’s schema as `reportSchema` to opt in.

### Breaking changes

- **Callback fixtures.** Supply `source`, `trigger`, `attemptId`, `operationId` and `userMessageId` when constructing `connect` or `policy` inputs by hand. Setup callbacks now type the shared turn fields as read-only.

## @dimah-agent/server@0.5.0

### Release cancelled reservations and save job results before charging

A turn keeps its reservation pending through every `beforeProvider` check. Cancelling tool setup releases the reservation and closes a late connection. Set `setupTimeoutMs` to bound setup separately from generation.

- **Jobs.** Pass `onResult` to `agents.api.generate` to persist a validated result in the app. A failed save still settles reported usage.
- **Cleanup.** Pass a positive `limit` to `agents.usage.releaseExpired` to bound work across both hold states.
- **Reports.** Filter retained history by `modelId` or `provider`. Group `breakdown` by either field or by UTC hour, day or month.

### Breaking changes

- **Errors.** Handle `RESULT_SAVE_FAILED` in exhaustive server error handlers and `onResult` in error phase switches.
- **Plugins.** Run final credit writes in the exclusive `commitAdmission` hook. All `beforeProvider` checks now see a pending usage reservation.
- **Callback fixtures.** Include `abortSignal` when constructing agent setup callback arguments by hand.
- **Reports.** Handle the additional grouping fields in exhaustive switches on `BreakdownInput["by"]`.

## @dimah-agent/server@0.4.0

### Continue API development on 0.x

Version `0.4.0` has the same API as the premature `1.0.0` release. If you installed `1.0.0`, switch each installed `@dimah-agent` package to `0.4.0` to receive future updates on the development line. Keep the two packages at matching versions.

Upgrading from `0.3.0` adds `maxOpenHolds` to limit simultaneous turns per budget and `agents.usage.breakdown()` to compare usage by agent, subject or source.

### Breaking changes

- **Database.** Upgrade to [usage schema 1.2.0](https://agent.dimah.dev/docs/usage/schema#upgrade-to-120) before serving traffic, even without a cap. Kysely's `migrate(client)` counts open holds. Include the documented backfill in Drizzle and Prisma migrations. Skip this step if you already migrated for `1.0.0`.
- **Types.** Include `openHolds` and `maxOpenHolds` in manually constructed `BudgetSnapshot` values. Handle `TOO_MANY_OPEN_HOLDS` in exhaustive usage error handlers.

## @dimah-agent/server@0.3.0

### Throw and narrow server errors from the package entry

`@dimah-agent/server` exports `agentError` and `isAgentError`. App hooks can throw `agentError("CONTINUATION_FORBIDDEN")` and keep the HTTP status from `SERVER_ERROR_STATUS`. `isAgentError` matches an `AgentError` from another copy of the package.

### Chat POST works with the Next.js App Router request

`agents.handler` rebuilds a POST from the request URL, headers, and body. A Next.js route can export the handler directly. A signed-out chat request returns `401 SUBJECT_REQUIRED`.

## @dimah-agent/server@0.1.1

### Package guides for chat, background jobs, and shared credit limits

The server README shows how to stream replies with `useChat` and summarize a ticket with `agents.api.generate`. The usage README walks through a monthly credit limit, from the first reservation to the final charge.

## @dimah-agent/server@0.1.0

### The handler routes turns through better-call

`handler` serves `POST /api/agent/:agent` by default. `agents.routes` lists the routes at runtime. A path the router does not serve returns `ROUTE_NOT_FOUND`.

### Chat requests are capped and checked before a turn starts

`handler` accepts only `application/json`, rejects a body over `maxRequestBodySize`, and validates messages with the AI SDK. An abort settles from finished steps when those steps reported tokens.

### Named agents start only after the server admits the turn

`dimahAgent` serves a chat turn at `/api/agent/:agent`. The model and the tool allow-list stay on the server. `usage()` reserves every budget before the model is called and settles from provider usage.

### Plugins can mount HTTP endpoints under their id

`createAgentEndpoint` adds a route under `/{pluginId}/`. The usage plugin serves `GET /usage/budget` when `canReadBudget` allows the signed-in subject.

### Control agent access and price each model step

Use `authorize` on an agent to check chat and job access before reserving credits or connecting tools. A denial returns `403 AGENT_FORBIDDEN`.

- **Output.** `maxOutputTokens` caps every step, including overrides in `prepareStep`.
- **Pricing.** `settle` and `toCredits` receive each completed step's model, provider and usage alongside the turn total.
- **Missing counts.** Successful turns without input and output counts settle at the quoted hold. Set `unreportedUsage: "toCredits"` to supply your own fallback.
- **Types.** `api.generate` checks registered agent names. Use a plugin factory to infer the caller's fields in inline plugins.

### Base paths normalize in linear time

`dimahAgent()` removes trailing slashes from `basePath` in a single pass and rejects empty path segments inside the route.

### Retry an operation without repeating its charge

Chat and jobs have separate replay keys. Each regeneration and verified tool continuation has its own operation ID across retries.

- **Context.** `resolveContext` supplies typed app data to chat callbacks and plugins. Jobs on that instance supply `context` directly.
- **Refunds.** A first `prepareStep` failure releases the hold if no model or tool execution started.
- **Partial turns.** A later `prepareStep` failure settles the completed steps with reported usage.
- **Recovery.** Save the report from `onSettlementFailure` and call `agents.usage.recoverSettlement()` to finish a liable attempt once.
- **Expiry.** A late charge after cleanup reports `SETTLEMENT_FAILED` and leaves the closed hold unchanged.

### Breaking changes

- **Regeneration.** Supply an `operationId` or target `messageId` to avoid `OPERATION_ID_REQUIRED`.
- **Tools.** Verify the new `continue` trigger in `prepareMessages` and return trusted messages with an operation ID to avoid `CONTINUATION_FORBIDDEN`.
- **Storage.** Upgrade usage schema `1.0.0` to `1.1.0` before serving traffic. Stale databases deny admission.
- **Tests.** Import `createMemoryLedger` from `@dimah-agent/usage/testing`. Use a database client in production. Custom ledger writes and their types are private.
- **HTTP.** Handle `405 METHOD_NOT_ALLOWED` with an `Allow` header for unsupported methods on known routes.

### Plugin handlers receive typed inputs

`createAgentEndpoint` infers the validated query and body from the supplied schemas. Invalid inputs return `400 INVALID_BODY`.

- **Agent lookup.** Only registered agent names can start a turn.
- **Tool choice.** A step cannot force a tool outside the active allow-list.
- **Types.** A plugin without methods preserves the types of other plugins' methods. SQL apps can import the Prisma adapter without MongoDB types.
- **Migrations.** `migrate` propagates a failed version check before attempting to create tables.

### Plugin routes match the methods in Allow

The server checks allowed methods using the same route patterns as better-call. `createAgentEndpoint` infers the handler's `params` from the route pattern.

### Breaking changes

- **Wildcards.** Use `/files/:path+` to match nested paths. With `/files/*`, a request for `/files/dir/report` now returns `404` for unsupported methods as well as `GET`.
- **Plugin POST routes.** Use `/files/:path+` for one or more segments. Setup rejects POST patterns that can also match the chat route.
- **Parameter types.** Use the names declared in the route and check optional parameters for `undefined`.

### Save chat replies and request typed job results

Set `chat.onEnd` to receive the assistant message and stream outcome. Pass an AI SDK `Output` specification to `api.generate` for a typed `result.output`.

- **Visibility.** Set `chat.sendReasoning` and `chat.sendSources` on the agent to control the UI stream.
- **Execution.** Set `toolCallConcurrency` and `maxRetries` for both chat and jobs.
- **Stopping.** Supply SDK `stopWhen` conditions to end the loop before `maxSteps`.
- **Charges.** Reported usage still settles if structured output validation or UI serialization fails.

### Breaking changes

- **Continuations.** Submit complete tool steps and ensure the verified history matches the connected tools' schemas. Partial or invalid continuations return `CONTINUATION_FORBIDDEN`.
- **Job history.** Pair tool results and approvals with their requests. Invalid histories return `INVALID_BODY` before admission.
- **Tool policy.** Return an explicit `tools` array from a configured policy. An invalid list returns `CONFIGURATION_ERROR`.

### Inspect turn failures and usage history

`onError` reports the phase and attempt ID even after streaming starts. Use the same ID with `agents.usage.getHold()` to inspect the reservation.

- **Generation.** Agents accept `maxOutputTokens` and `timeoutMs`, and jobs accept an `abortSignal`.
- **Charges.** Interrupted jobs settle completed steps with reported usage.
- **Pricing.** Each hold records the configured model, provider, optional pricing version and metadata, and reported cache and reasoning counts.
- **History.** `listHolds()` and `summary()` read retained attempts from server code.
- **Retention.** `pruneHistory()` removes closed attempts while preserving balances and settled replay keys.
- **Chat.** Set system messages in agent instructions or `prepareMessages`. Browser system messages return `INVALID_BODY`.
- **Failures.** Jobs throw `AgentError` with an attempt ID and a retry hint.

### A retry keeps its own credit reservation

`handler` and `api.generate` give each attempt a unique `attemptId`. A late callback from an expired turn cannot spend or release a retry's credits.

- **Admission.** A denial by a later plugin releases earlier reservations before the model starts.
- **Settlement.** Concurrent workers adjust each budget once, even when cleanup overlaps with settlement.
- **SQLite.** Drizzle with `better-sqlite3` rolls back the full reservation when any budget is short.
- **Plugins.** A failing final hook still lets the other plugins finish and the tool connection close.
- **Pricing.** `toCredits` receives typed token details, including cached input and reasoning tokens from completed steps on abort.

### Each reservation keeps its budget limits and settlement history

Schema `1.1.0` records the quoted limits, liability time and reason each hold closed. A missing budget link or an unsafe balance rolls back the full settlement.

- **Reservations.** PostgreSQL and SQLite enforce one open hold per subject, agent, source and message.
- **Hooks.** The server supplies a unique `attemptId` for each attempt.
- **Cleanup.** `releaseExpired()` processes expired holds in batches using each hold's stored deadline.
