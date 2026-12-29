---
packages:
  "@dimah-agent/usage": minor
---

### Find the original attempt after a retry

`agents.usage.getOperation()` returns the open or settled attempt ID and status for a subject, agent, trigger and operation ID. After pruning, the lookup still identifies the settled attempt and returns `pruned: true`.
