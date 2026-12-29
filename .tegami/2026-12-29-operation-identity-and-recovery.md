---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Retry an operation without repeating its charge

Chat and jobs have separate replay keys. Each regeneration and verified tool continuation has its own operation ID across retries.

- **Context.** `resolveContext` supplies typed app data to chat callbacks and plugins. Jobs on that instance supply `context` directly.
- **Refunds.** A first `prepareStep` failure releases the hold if no model or tool execution started.
- **Partial turns.** A later `prepareStep` failure settles the completed steps with reported usage.
- **Recovery.** Save the report from `onSettlementFailure` and call `agents.usage.recoverSettlement()` to finish a liable attempt once.
- **Expiry.** A late charge after cleanup reports `SETTLEMENT_FAILED` and leaves the closed hold unchanged.

#### Breaking changes

- **Regeneration.** Supply an `operationId` or target `messageId` to avoid `OPERATION_ID_REQUIRED`.
- **Tools.** Verify the new `continue` trigger in `prepareMessages` and return trusted messages with an operation ID to avoid `CONTINUATION_FORBIDDEN`.
- **Storage.** Upgrade usage schema `1.0.0` to `1.1.0` before serving traffic. Stale databases deny admission.
- **Tests.** Import `createMemoryLedger` from `@dimah-agent/usage/testing`. Use a database client in production. Custom ledger writes and their types are private.
- **HTTP.** Handle `405 METHOD_NOT_ALLOWED` with an `Allow` header for unsupported methods on known routes.
