---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Limit tool executions and see why a turn ended

`policy` accepts `maxToolCalls` and `toolLimits` to cap server tool executions across a turn, including parallel calls and approved tools.

- **Turn details.** Jobs, `onResult` and `chat.onEnd` report the step count, finish reason, SDK loop outcome and matching stop conditions.
- **Usage isolation.** Changes to token counts in step callbacks or settlement observers leave other plugins' charges and job usage intact.
- **Hold accuracy.** `summary` and `breakdown` report excess charges above individual holds and credits kept at liable expiry on the existing schema.
