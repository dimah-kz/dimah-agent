# <img src="apps/docs/src/app/icon.svg" width="32" height="32" alt="" align="middle"> dimah-agent

[![npm](https://img.shields.io/npm/v/@dimah-agent/server.svg)](https://www.npmjs.com/package/@dimah-agent/server)
[![CI](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml)

**Define an agent once. Run it in chat and background jobs.**

dimah-agent is a TypeScript backend for the [Vercel AI SDK](https://ai-sdk.dev/).
Use the same `support` agent to answer a customer in chat and summarize
the ticket when it closes. Your server decides which model to use, who
can run the agent, and which tools each person can access.

With the optional [usage plugin](https://agent.dimah.dev/docs/usage),
both requests count toward the same credit limit in your database.

[Quickstart](https://agent.dimah.dev/docs/quickstart) · [Documentation](https://agent.dimah.dev/docs) · [Next.js example](examples/with-nextjs) · [Discussions](https://github.com/dimah-kz/dimah-agent/discussions)

> When I read an agent’s definition, I want to know who can run it and
> what it can do on their behalf.
>
> — [Dimah](https://dimah.dev), creator of dimah-agent ·
> [Why I built dimah-agent](https://agent.dimah.dev/docs#why-i-built-dimah-agent)

## Install

Use Node.js 24 or later. This example uses Next.js, OpenAI, and an existing
[Better Auth session](https://www.better-auth.com/docs/concepts/session-management).
You can keep your own AI SDK provider and sign-in flow.

```bash
npm i @dimah-agent/server ai@^7.1.15 @ai-sdk/openai @ai-sdk/react
```

## Define an agent

Set `OPENAI_API_KEY` on the server. In `lib/agents.ts`, name the agent
`support` and use `resolveSubject` to identify the signed-in user.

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

Mount the [HTTP handler](https://agent.dimah.dev/docs/handler) in
`app/api/agent/[...path]/route.ts`. This one route serves every agent you define.

```ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;
```

In your chat page, point `DefaultChatTransport` at `/api/agent/support`.
The last part of the URL selects the agent. The
[quickstart](https://agent.dimah.dev/docs/quickstart#send-a-message)
shows the complete `useChat` form.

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

## Give the agent tools

An agent starts with no tools. To let customers look up orders and staff
issue refunds, load both tools in `connect` and choose which ones to allow
in [`policy`](https://agent.dimah.dev/docs/tools). The server checks that
list on every step. Each tool still checks access to the specific order.
Use `source` in both callbacks to skip the connection and return an empty
list for the summary job. [Test both paths](https://agent.dimah.dev/docs/testing)
with a local model.

## Packages

Start with the server. Keep the server and its optional plugins on the same version.

| Package                                                                    | Use it to                                                                         |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [`@dimah-agent/server`](https://www.npmjs.com/package/@dimah-agent/server) | Stream chat with `agents.handler` or run a job with `agents.api.generate`.        |
| [`@dimah-agent/usage`](https://www.npmjs.com/package/@dimah-agent/usage)   | Reserve credits in PostgreSQL or SQLite and prevent duplicate charges on retries. |
| [`@dimah-agent/rate-limit`](https://agent.dimah.dev/docs/rate-limit)       | Limit requests per time window across chat and jobs with PostgreSQL or SQLite.    |

## For coding agents

Use the [Markdown index](https://agent.dimah.dev/llms.txt) to find a page or
read the [full documentation](https://agent.dimah.dev/llms-full.txt).
Append `.md` to a page URL to read it as Markdown, for example
[quickstart.md](https://agent.dimah.dev/docs/quickstart.md).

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

## Founders and contributors

[<img src="apps/docs/public/dimah-avatar.png" width="32" height="32" alt="" align="middle"> Dimah](https://dimah.dev)
&nbsp; · &nbsp;
[<img src="apps/docs/public/arya-avatar.webp" width="32" height="32" alt="" align="middle"> Arya Askarzadeh](https://aryaaskarzadeh.com)

[MIT license](LICENSE)
