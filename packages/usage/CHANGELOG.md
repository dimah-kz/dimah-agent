## @dimah-agent/usage@0.1.0

### Named agents start only after the server admits the turn

`dimahAgent` serves a chat turn at `/api/agent/:agent`. The model and the tool allow-list stay on the server. `usage()` reserves every budget before the model is called and settles from provider usage.

### Plugins can mount HTTP endpoints under their id

`createAgentEndpoint` adds a route under `/{pluginId}/`. The usage plugin serves `GET /usage/budget` when `canReadBudget` allows the signed-in subject.

### Usage holds work on SQLite

The usage plugin reserves and settles credits on SQLite as well as Postgres. The same conditional increment keeps two overlapping turns from spending the last credit.

### Control agent access and price each model step

Use `authorize` on an agent to check chat and job access before reserving credits or connecting tools. A denial returns `403 AGENT_FORBIDDEN`.

- **Output.** `maxOutputTokens` caps every step, including overrides in `prepareStep`.
- **Pricing.** `settle` and `toCredits` receive each completed step's model, provider and usage alongside the turn total.
- **Missing counts.** Successful turns without input and output counts settle at the quoted hold. Set `unreportedUsage: "toCredits"` to supply your own fallback.
- **Types.** `api.generate` checks registered agent names. Use a plugin factory to infer the caller's fields in inline plugins.

### Plugin handlers receive typed inputs

`createAgentEndpoint` infers the validated query and body from the supplied schemas. Invalid inputs return `400 INVALID_BODY`.

- **Agent lookup.** Only registered agent names can start a turn.
- **Tool choice.** A step cannot force a tool outside the active allow-list.
- **Types.** A plugin without methods preserves the types of other plugins' methods. SQL apps can import the Prisma adapter without MongoDB types.
- **Migrations.** `migrate` propagates a failed version check before attempting to create tables.

### Inspect turn failures and usage history

`onError` reports the phase and attempt ID even after streaming starts. Use the same ID with `agents.usage.getHold()` to inspect the reservation.

- **Generation.** Agents accept `maxOutputTokens` and `timeoutMs`, and jobs accept an `abortSignal`.
- **Charges.** Interrupted jobs settle completed steps with reported usage.
- **Pricing.** Each hold records the configured model, provider, optional pricing version and metadata, and reported cache and reasoning counts.
- **History.** `listHolds()` and `summary()` read retained attempts from server code.
- **Retention.** `pruneHistory()` removes closed attempts while preserving balances and settled replay keys.

- **Chat.** Set system messages in agent instructions or `prepareMessages`. Browser system messages return `INVALID_BODY`.
- **Failures.** Jobs throw `AgentError` with an attempt ID and a retry hint.
- **Custom ledgers.** `UsageLedger` includes the four history methods.

### A retry keeps its own credit reservation

`handler` and `api.generate` give each attempt a unique `attemptId`. A late callback from an expired turn cannot spend or release a retry's credits.

- **Admission.** A denial by a later plugin releases earlier reservations before the model starts.
- **Settlement.** Concurrent workers adjust each budget once, even when cleanup overlaps with settlement.
- **SQLite.** Drizzle with `better-sqlite3` rolls back the full reservation when any budget is short.
- **Plugins.** A failing final hook still lets the other plugins finish and the tool connection close.
- **Pricing.** `toCredits` receives typed token details, including cached input and reasoning tokens from completed steps on abort.

### Each reservation keeps its budget limits and settlement history

Schema `1.0.0` records the quoted limits, liability time and reason each hold closed. A missing budget link or an unsafe balance rolls back the full settlement.

- **Reservations.** PostgreSQL and SQLite enforce one open hold per subject, agent and message.
- **Hooks.** The server supplies a unique `attemptId` for each attempt.
- **Cleanup.** `releaseExpired()` processes expired holds in batches using each hold's stored deadline.
