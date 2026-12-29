# Contributing

Read the [architecture](docs/agents/architecture.md) before proposing a package, schema or API change. Use [Discussions](https://github.com/dimah-kz/dimah-agent/discussions) for design questions and [private reports](SECURITY.md) for security issues.

## Local checks

Use Node.js 24 and the pnpm version pinned in `package.json`. Run these commands from the workspace root.

```bash
pnpm install --frozen-lockfile
pnpm format:check
pnpm sherif
pnpm build
pnpm check-packages
pnpm lint
pnpm check-types
pnpm test
```

The [Next.js example](examples/with-nextjs) works with a mock model. CI also runs concurrent ledger tests against PostgreSQL 18. To include them locally, set `DIMAH_AGENT_TEST_POSTGRES_URL` to a disposable database where the test user can create schemas.

## Check documentation links

Start the docs with `pnpm --filter docs dev`. In another terminal, run
`pnpm check-docs http://localhost:3000` with the URL printed by Next.js.
This checks the Markdown index and full text against each page, then
checks links to the guides from Markdown and all three READMEs.

## Pull requests

Branch from `main`. Explain the problem and how you tested the change. Include a regression test for fixes. Follow the [changelog guide](docs/agents/changelog.md) for changes that ship to npm. Tegami generates the package versions, lock and changelogs.

For schema changes, regenerate the example and follow the [release checklist](docs/agents/release.md).
