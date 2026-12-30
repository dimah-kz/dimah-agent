---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Release cancelled reservations and save job results before charging

A turn keeps its reservation pending through every `beforeProvider` check. Cancelling tool setup releases the reservation and closes a late connection. Set `setupTimeoutMs` to bound setup separately from generation.

- **Jobs.** Pass `onResult` to `agents.api.generate` to persist a validated result in the app. A failed save still settles reported usage.
- **Cleanup.** Pass a positive `limit` to `agents.usage.releaseExpired` to bound work across both hold states.
- **Reports.** Filter retained history by `modelId` or `provider`. Group `breakdown` by either field or by UTC hour, day or month.

#### Breaking changes

- **Errors.** Handle `RESULT_SAVE_FAILED` in exhaustive server error handlers and `onResult` in error phase switches.
- **Plugins.** Run final credit writes in the exclusive `commitAdmission` hook. All `beforeProvider` checks now see a pending usage reservation.
- **Callback fixtures.** Include `abortSignal` when constructing agent setup callback arguments by hand.
- **Reports.** Handle the additional grouping fields in exhaustive switches on `BreakdownInput["by"]`.
