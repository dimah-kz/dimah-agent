---
packages:
  "@dimah-agent/server": patch
---

### Chat POST works with the Next.js App Router request

`agents.handler` rebuilds a POST from the request URL, headers, and body. A Next.js route can export the handler directly. A signed-out chat request returns `401 SUBJECT_REQUIRED`.
