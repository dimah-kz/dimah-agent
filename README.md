# <img src="apps/docs/src/app/icon.svg" width="32" height="32" alt="" align="middle"> dimah-agent

[![npm](https://img.shields.io/npm/v/@dimah-agent/server.svg)](https://www.npmjs.com/package/@dimah-agent/server)
[![CI](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml)

**Define an agent once. Run it in chat and background jobs.**

dimah-agent is a TypeScript backend for named agents built on the
[Vercel AI SDK](https://ai-sdk.dev/). Use the same `support` agent to stream
a reply and summarize the ticket later. Your server chooses the model and
checks which tools each caller can use. The AI SDK runs the turn.

The [server API takes inspiration from Better Auth](https://agent.dimah.dev/docs#if-you-know-better-auth).
One instance exposes `handler` for HTTP and `api` for server calls. Add plugins
to that instance and keep your existing auth.

[Quickstart](https://agent.dimah.dev/docs/quickstart) · [Documentation](https://agent.dimah.dev/docs) · [Next.js example](examples/with-nextjs) · [Discussions](https://github.com/dimah-kz/dimah-agent/discussions)

> When I read an agent’s definition, I want to know who can run it and
> what it can do on their behalf.
>
> — [Dimah](https://dimah.dev), creator of dimah-agent ·
> [Why I built dimah-agent](https://agent.dimah.dev/docs#why-i-built-dimah-agent)

## Install

Install the server and the AI SDK on Node.js 24 or later.

```bash
npm i @dimah-agent/server ai@^7.1.15
```

To reserve credits before a turn starts, add the [usage plugin](https://agent.dimah.dev/docs/usage).
Keep both `@dimah-agent` packages on the same version.

```bash
npm i @dimah-agent/usage
```

## Define an agent

```ts
import { dimahAgent } from "@dimah-agent/server";

export const agents = dimahAgent({
  resolveSubject,
  agents: {
    support: {
      model,
      connect,
      policy: () => ({ tools: ["search_code"] }),
    },
  },
});
```

Supply your session lookup, AI SDK model, and tool connection. Only
`search_code` can reach the model, even if `connect` returns other tools.

| Package                                                                    | Use it to                                                                    |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [`@dimah-agent/server`](https://www.npmjs.com/package/@dimah-agent/server) | Stream chat with `agents.handler` or run a job with `agents.api.generate`.   |
| [`@dimah-agent/usage`](https://www.npmjs.com/package/@dimah-agent/usage)   | Reserve credits in PostgreSQL or SQLite and settle charges from token usage. |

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
