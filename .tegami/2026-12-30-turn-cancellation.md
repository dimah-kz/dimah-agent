---
packages:
  "@dimah-agent/server": patch
---

### Cancelled turns stop before the next model call

`agents.handler` and `agents.api.generate` check for cancellation after tool setup and step preparation. If no model call or tool execution has started, the server releases the reservation.

If the deadline expires during cleanup, `agents.api.generate` keeps the original error code and retry hint.
