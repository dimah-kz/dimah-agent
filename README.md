# <img src="apps/docs/src/app/icon.svg" width="32" height="32" alt="" align="middle"> dimah-agent

The server backend for named agents. A chat sends messages to `/api/agent/support`.
Your server chooses the model, filters tools for the caller, and decides whether
the turn starts. The AI SDK handles generation and streaming.

[![CI](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dimah-kz/dimah-agent/actions/workflows/ci.yml)

[Quickstart](https://agent.dimah.dev/docs/quickstart) · [Documentation](https://agent.dimah.dev/docs) · [Next.js example](examples/with-nextjs) · [Discussions](https://github.com/dimah-kz/dimah-agent/discussions)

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
