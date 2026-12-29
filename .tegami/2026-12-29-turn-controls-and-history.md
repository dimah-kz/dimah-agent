---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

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
