---
packages:
  "@dimah-agent/server": minor
---

### Save chat replies and request typed job results

Set `chat.onEnd` to receive the assistant message and stream outcome. Pass an AI SDK `Output` specification to `api.generate` for a typed `result.output`.

- **Visibility.** Set `chat.sendReasoning` and `chat.sendSources` on the agent to control the UI stream.
- **Execution.** Set `toolCallConcurrency` and `maxRetries` for both chat and jobs.
- **Stopping.** Supply SDK `stopWhen` conditions to end the loop before `maxSteps`.
- **Charges.** Reported usage still settles if structured output validation or UI serialization fails.

#### Breaking changes

- **Continuations.** Submit complete tool steps and ensure the verified history matches the connected tools' schemas. Partial or invalid continuations return `CONTINUATION_FORBIDDEN`.
- **Job history.** Pair tool results and approvals with their requests. Invalid histories return `INVALID_BODY` before admission.
- **Tool policy.** Return an explicit `tools` array from a configured policy. An invalid list returns `CONFIGURATION_ERROR`.
