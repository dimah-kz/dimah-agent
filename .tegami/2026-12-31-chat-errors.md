---
packages:
  "@dimah-agent/server": minor
---

### Read chat error codes and retry delays in the browser

`parseAgentError` from `@dimah-agent/server/client` decodes pre-stream
errors, including plugin codes, attempt IDs and retry delays. It returns
`undefined` when the transport has no valid error payload.
