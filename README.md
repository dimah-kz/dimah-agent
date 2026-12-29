# <img src="apps/docs/src/app/icon.svg" width="32" height="32" alt="" align="middle"> dimah-agent

[![npm](https://img.shields.io/npm/v/@dimah-agent/server.svg)](https://www.npmjs.com/package/@dimah-agent/server)
[![CI](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml)

**Define an agent once. Run it in chat and background jobs.**

dimah-agent is a TypeScript backend for named agents built on the
[Vercel AI SDK](https://ai-sdk.dev/). A customer chats with `support`.
When the ticket closes, a background job asks `support` for a summary.
Both use the same model and tool permissions, defined on your server.

[Quickstart](https://agent.dimah.dev/docs/quickstart) · [Documentation](https://agent.dimah.dev/docs) · [Next.js example](examples/with-nextjs) · [Discussions](https://github.com/dimah-kz/dimah-agent/discussions)

> When I read an agent’s definition, I want to know who can run it and
> what it can do on their behalf.
>
> — [Dimah](https://dimah.dev), creator of dimah-agent ·
> [Why I built dimah-agent](https://agent.dimah.dev/docs#why-i-built-dimah-agent)

## Install

Use Node.js 24 or later. This example uses OpenAI and reads an existing
[Better Auth](https://agent.dimah.dev/docs#if-you-know-better-auth) session.
You can use your own AI SDK provider and sign-in flow.

```bash
npm i @dimah-agent/server ai@^7.1.15 @ai-sdk/openai
```

To try it without a provider key, run the [local demo](https://agent.dimah.dev/docs/quickstart#try-the-local-demo).

## Define an agent

Set `OPENAI_API_KEY` on the server. In `lib/agents.ts`, read the session
and give your agent a name.

```ts
import { openai } from "@ai-sdk/openai";
import { dimahAgent } from "@dimah-agent/server";
import { auth } from "@/lib/auth";

export const agents = dimahAgent({
  async resolveSubject({ request }) {
    const session = await auth.api.getSession({ headers: request.headers });
    return session ? { id: session.user.id } : null;
  },
  agents: {
    support: {
      model: openai("gpt-4.1-mini"),
      instructions: "Help with support tickets. Keep replies brief.",
    },
  },
});
```

## Stream a reply

Mount the handler in `app/api/agent/[...path]/route.ts` and point the
AI SDK's `DefaultChatTransport` at `/api/agent/support`. The
[quickstart](https://agent.dimah.dev/docs/quickstart#send-a-message) includes
the complete `useChat` page.

```ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;
```

## Summarize the ticket

In a [background job](https://agent.dimah.dev/docs/generate), pass the
user ID and the transcript you saved. Reuse the job ID on retries.

```ts
import { agents } from "@/lib/agents";

const { text } = await agents.api.generate({
  agent: "support",
  subject: { id: ticket.userId },
  prompt: "Summarize this ticket for the next shift.\n" + ticket.transcript,
  idempotencyKey: job.id,
});
```

The agent starts with no tools. To give customers and staff different
permissions, load tools in [`connect`](https://agent.dimah.dev/docs/tools)
and allow names in `policy`. The server enforces that list on every step.

## Packages

Add the [usage plugin](https://agent.dimah.dev/docs/usage) when chat and
jobs need a shared credit budget and duplicate request checks. Keep both
packages on the same version.

```bash
npm i @dimah-agent/usage
```

| Package                                                                    | Use it to                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`@dimah-agent/server`](https://www.npmjs.com/package/@dimah-agent/server) | Stream chat with `agents.handler` or run a job with `agents.api.generate`.   |
| [`@dimah-agent/usage`](https://www.npmjs.com/package/@dimah-agent/usage)   | Reserve credits in PostgreSQL or SQLite and settle charges from token usage. |

## For coding agents

Use the [Markdown index](https://agent.dimah.dev/llms.txt) to find a page or
read the [full documentation](https://agent.dimah.dev/llms-full.txt).
Each page is available at its URL plus `.md`.

## Development

Use Node.js 24+ and pnpm 12+. The [example](examples/with-nextjs) includes a
local model for testing without a provider key.

```bash
pnpm install
pnpm build
pnpm check-types
pnpm lint
pnpm test
```

See the [contributing guide](CONTRIBUTING.md) and [architecture](docs/agents/architecture.md) before extending the packages. Report security issues [privately](SECURITY.md).

[MIT license](LICENSE)
