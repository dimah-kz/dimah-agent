---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Choose tools by turn and stop before another paid step

Use `source` and `trigger` in `connect` and `policy` to give the same agent different tools in chat and jobs. Both callbacks receive the final operation ID, user message ID and attempt ID.

- **Testing.** Import `createTestAgent` from `@dimah-agent/server/testing` to exercise the HTTP handler and job API with a local model.
- **Costs.** Set `usage({ stopWhen, ... })` to check estimated spend between steps. Opting in can call `toCredits` multiple times, so keep pricing free of side effects. Final settlement still covers the full reported usage.
- **Plugins.** Return `true` from `hooks.stopWhen` to stop the SDK loop after a completed step.
- **Reports.** The SQL adapters can aggregate retained usage in the database with the existing tables. For Prisma on PostgreSQL, pass the client’s schema as `reportSchema` to opt in.

#### Breaking changes

- **Callback fixtures.** Supply `source`, `trigger`, `attemptId`, `operationId` and `userMessageId` when constructing `connect` or `policy` inputs by hand. Setup callbacks now type the shared turn fields as read-only.
