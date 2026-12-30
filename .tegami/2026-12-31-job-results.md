---
packages:
  "@dimah-agent/server": minor
---

### Saved jobs keep their validated output and retry status

`api.generate` gives `onResult` a separate copy of the validated result.
Edits to nested objects and arrays leave the returned output intact.

#### Breaking changes

- **Handle settlement failures by phase.** After a successful job, a failing settlement hook always produces non-retryable `SETTLEMENT_FAILED`, even when it throws an `AgentError`. Read the original error from `cause` or `onError`.
- **Use cloneable data with `onResult`.** The callback receives a structured clone. Custom class prototypes are lost and uncloneable values cause `RESULT_SAVE_FAILED`. Jobs without this callback skip cloning.
