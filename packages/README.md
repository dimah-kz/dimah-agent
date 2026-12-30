# packages/

Published libraries.

The packages are `@dimah-agent/server`, `@dimah-agent/usage` and `@dimah-agent/rate-limit`. The workspace root is named `dimah-agent-workspace` and stays private. Do not publish an unscoped `dimah-agent` package. pnpm rejects two workspace packages with the same name.

Read [docs/agents/architecture.md](../docs/agents/architecture.md) before adding a package. Server does not import the usage plugin. Usage peers on server. Do not add React, a CLI, or a `core` package until that file says the trigger is met.

Source layout follows the same split as dimah-s3, sized to this library:

`@dimah-agent/server`

| Path                 | Owns                                                          |
| -------------------- | ------------------------------------------------------------- |
| `src/dimah-agent.ts` | `dimahAgent()`. Creates the instance once.                    |
| `src/http/`          | The better-call router, the turn route, and the chat request. |
| `src/api/`           | `api.generate`. Same begin path as the handler.               |
| `src/turn/`          | The one path that filters tools and calls the model.          |
| `src/plugin/`        | The plugin contract, including endpoints, and the merge.      |
| `src/error.ts`       | `AgentError`, `agentError`, `isAgentError`, and the codes.    |

`@dimah-agent/usage`

| Path                                             | Owns                                               |
| ------------------------------------------------ | -------------------------------------------------- |
| `src/plugin/`                                    | `usage()`.                                         |
| `src/store/`                                     | The ledger: memory for tests, FumaDB for Postgres. |
| `src/schema/`                                    | The FumaDB schema.                                 |
| `src/adapters/`                                  | Drizzle, Prisma, and Kysely adapters.              |
| `src/fuma-db.ts`, `src/migrate.ts`, `src/cli.ts` | Client, migrate, and the schema CLI.               |

`@dimah-agent/rate-limit` owns the request window rules and its optional Kysely adapter. Its `/testing` entry supplies a process-local store. The plugin works without `usage()`.

A package, once added, uses:

- `@workspace/typescript-config/node-library.json`
- `@workspace/eslint-config/base`
- `@workspace/tsdown-config` for the bundle, then `tsc` for declarations, then `node ../../tooling/tsdown-config/dts-extensions.mjs`
- `@workspace/vitest-config` for tests
