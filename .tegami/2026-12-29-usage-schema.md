---
packages:
  "@dimah-agent/server": minor
  "@dimah-agent/usage": minor
---

### Each reservation keeps its budget limits and settlement history

Schema `1.1.0` records the quoted limits, liability time and reason each hold closed. A missing budget link or an unsafe balance rolls back the full settlement.

- **Reservations.** PostgreSQL and SQLite enforce one open hold per subject, agent, source and message.
- **Hooks.** The server supplies a unique `attemptId` for each attempt.
- **Cleanup.** `releaseExpired()` processes expired holds in batches using each hold's stored deadline.
