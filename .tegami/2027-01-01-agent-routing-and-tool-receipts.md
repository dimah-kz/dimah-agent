---
packages:
  "@dimah-agent/server": minor
---

### Agents support private jobs, per-turn model routing and tool receipts

Set `chat: false` to keep an agent available to `api.generate` while its name returns `404 AGENT_UNKNOWN` in chat. `prepareStep(options, turn)` can choose a model using the authorized subject and app context for this attempt.

- **Tool receipts.** `onToolExecutionStart` and `onToolExecutionEnd` identify approved local calls and report their duration and outcome without exposing tool arguments or results.
- **Retries.** `toolReceiptKey` gives the tool the same key as the callbacks when an operation retries the same tool call.
- **Cancellation.** Cancelling during step preparation stops the selected model from starting.

#### Breaking changes

- **Chat configuration.** Check for `false` before reading properties on `AgentDefinition.chat`.
- **Step callbacks.** Pass the turn as the second argument if you invoke `AgentDefinition.prepareStep` directly. Existing one-argument callback definitions still work.
- **Error reporting.** Include `toolStart` and `toolEnd` in exhaustive checks of `ErrorPhase`.
