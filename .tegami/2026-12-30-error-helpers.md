---
packages:
  "@dimah-agent/server": minor
---

### Throw and narrow server errors from the package entry

`@dimah-agent/server` exports `agentError` and `isAgentError`. App hooks can throw `agentError("CONTINUATION_FORBIDDEN")` and keep the HTTP status from `SERVER_ERROR_STATUS`. `isAgentError` matches an `AgentError` from another copy of the package.
