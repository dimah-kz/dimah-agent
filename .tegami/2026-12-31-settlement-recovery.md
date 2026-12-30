---
packages:
  "@dimah-agent/usage": minor
---

### Give a delayed settlement more time

`agents.usage.deferExpiry({ id, until })` extends the deadline of one
liable attempt while keeping its credits and open slot. Cleanup can
process other holds, and the result tells you if expiry already won.
