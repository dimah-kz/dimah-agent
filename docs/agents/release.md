# Release

`@dimah-agent/server`, `@dimah-agent/usage` and `@dimah-agent/rate-limit` publish together on the npm `latest` dist-tag from `main`. Private workspace packages and `@workspace/*` tooling are ignored. The group is `dimah-agent` in `scripts/tegami.mts` (`syncBump`, `syncGitTag`). Do not publish an unscoped `dimah-agent` package.

`main` is the only release line. Feature work branches from `main` and merges back. `scripts/tegami.mts` picks the line from `RELEASE_BRANCH`, then `GITHUB_BASE_REF`, then `GITHUB_REF_NAME`, and refuses to version or publish on a branch missing from `lines`.

The [Publish workflow](../../.github/workflows/publish.yml) follows [Tegami's two-step CI flow](https://tegami.fuma-nama.dev/ci). Merging **Version Packages** approves publication. Keep the filename `publish.yml` in sync with npm trusted publishing and `scripts/tegami.mts`.

Prose: [changelog.md](./changelog.md). Do not edit `.tegami/publish-lock.yaml` or package `CHANGELOG.md` files.

## When to add a changelog

Add one when the published package changes behavior, public API, or build output:

```bash
pnpm tegami
```

Or write `.tegami/YYYY-MM-DD-slug.md` with each affected published package in `packages`. Skip repo-only docs, CI, and tooling. List all affected packages for a shared change.

## Bump types

All packages stay on `0.x` while the public API is in development.

| Type  | When                                                                   |
| ----- | ---------------------------------------------------------------------- |
| patch | Backward-compatible fix or internal change                             |
| minor | Feature or breaking change to the API, types, schema or other contract |

List every break under `#### Breaking changes`. The usage schema has its own version, `1.2.0`.

The `zeroMajorOnly` plugin in [scripts/tegami.mts](../../scripts/tegami.mts) rejects any version outside `0.x` before applying a draft or publishing a lock. This includes `--no-checks` and the CI dry run. Only remove the guard in a reviewed change with explicit maintainer approval for a stable release. The server and usage packages already used `1.0.0` in a premature release. Choose an unused version and account for consumers with `^1.0.0` when planning that release.

## Before a version

```bash
pnpm build
pnpm check-packages
pnpm check-types
pnpm lint
pnpm test
```

`pnpm check-packages` builds all three libraries, checks the manifests and file lists from `pnpm pack`, and loads each JavaScript entry point. It verifies the matching server peer version and compares the example's Drizzle schema with the built CLI output.

The same check installs all three tarballs outside the workspace in a temporary project. It type-checks [the consumer](../../tests/consumer/index.ts) with strict NodeNext settings and runs a mock job through the usage plugin. The install may need registry access to resolve dependencies. The job needs no provider key.

For schema changes, run `pnpm --filter @dimah-agent/example-with-nextjs db:generate` and format the generated file. Check the version and table names in the database setup guide. Verify overlapping reservations and duplicate settlement with independent PostgreSQL connections as well as the local test databases.

CI runs the connection pool tests on PostgreSQL 18. To include them locally, set `DIMAH_AGENT_TEST_POSTGRES_URL` to a disposable database before running `pnpm test`. The test role needs permission to create schemas. Each test creates and removes its own schema.

## Release from main

1. Merge changes with their `.tegami/*.md` entries. [CI](../../.github/workflows/ci.yml) rehearses the bump with `pnpm tegami version --no-checks` in a disposable checkout, checks all three versions and both server peers, then runs `pnpm tegami publish --dry-run`. The rehearsal has no publishing credentials.
2. After successful push CI at the tip of `main`, Publish runs `pnpm tegami ci`. Pending entries take priority over an older publish lock. Tegami opens or updates **Version Packages** on `tegami-version-packages-main`. Approve the bot's CI run if GitHub requests it.
3. Review both manifests, the exact server peer version, the generated changelogs and `.tegami/publish-lock.yaml`. Merge the version PR when checks pass and you are ready to publish.
4. After push CI passes again, `pnpm tegami ci` finds no pending entries and publishes from the merged lock. The `willPublish` hook builds each package before upload. Verify all npm `latest` versions, the server peer dependency, provenance and the grouped `dimah-agent@<version>` GitHub release.

Allow Actions to create pull requests and keep the default workflow token read-only. Only the version job can write pull requests. Only the publish job uses OIDC and the `npm` environment. Restrict that environment to `main` and keep long-lived npm tokens out of the workflow.

## Retry a failed release

Inspect the [Publish run](https://github.com/dimah-kz/dimah-agent/actions/workflows/publish.yml), npm versions and GitHub release. If the commit is still the tip of `main`, re-run the failed jobs. Tegami checks what already shipped before retrying. If `main` advanced, check its latest run instead. Resolve partial releases before merging new changelogs, since a new draft can replace the pending lock.

## First npm setup

Do this only when ready to create public packages. Before the first rate-limit release, configure trusted publishing for the new package. Use an npm account with publish access to the `@dimah-agent` scope and a current npm CLI with `npm trust`. In a clean checkout of the versioned commit, run `npm whoami` and `pnpm tegami npm pretrust --dry-run` first.

With explicit release authorization, run `pnpm tegami npm pretrust`. This publishes empty placeholders under the `temp` tag and registers trusted publishers. Verify both packages on npm against `dimah-kz/dimah-agent` and `publish.yml`. If Tegami updates the publish lock, include its generated changes in a reviewed PR. Never edit it manually. Follow [npm's trusted publishing guide](https://docs.npmjs.com/trusted-publishers/) for the first-publish deadline.
