# Release

`@dimah-agent/server` and `@dimah-agent/usage` publish together on the npm `latest` dist-tag from `main`. Private workspace packages and `@workspace/*` tooling are ignored. The group is `dimah-agent` in `scripts/tegami.mts` (`syncBump`, `syncGitTag`). Do not publish an unscoped `dimah-agent` package.

`main` is the only release line. Feature work branches from `main` and merges back. `scripts/tegami.mts` picks the line from `RELEASE_BRANCH`, then `GITHUB_BASE_REF`, then `GITHUB_REF_NAME`, and refuses to version or publish on a branch missing from `lines`.

The [Publish workflow](../../.github/workflows/publish.yml) separates versioning from publishing. Keep the filename `publish.yml` in sync with npm trusted publishing and `scripts/tegami.mts`.

Prose: [changelog.md](./changelog.md). Do not edit `.tegami/publish-lock.yaml` or package `CHANGELOG.md` files.

## When to add a changelog

Add one when the published package changes behavior, public API, or build output:

```bash
pnpm tegami
```

Or write `.tegami/YYYY-MM-DD-slug.md` with `@dimah-agent/server` or `@dimah-agent/usage` in `packages`. Skip repo-only docs, CI, and tooling. A change that ships in both packages lists both.

## Bump types

| Type  | When                                               |
| ----- | -------------------------------------------------- |
| patch | Fix, or an internal change with no consumer effect |
| minor | Backward-compatible feature                        |
| major | Breaking API, types, or consumer contract          |

The first npm release of both packages is `0.1.0`. Use a minor bump for the initial feature set. The database schema has its own version, `1.1.0`.

After the first release, the maintainer picks the bump. A breaking change is a `major` and is listed under `#### Breaking changes`.

## Before a version

```bash
pnpm build
pnpm check-packages
pnpm check-types
pnpm lint
pnpm test
```

`pnpm check-packages` builds both libraries, checks the manifests and file lists from `pnpm pack`, and loads each JavaScript entry point. It verifies the matching server peer version and compares the example's Drizzle schema with the built CLI output.

The same check installs both tarballs outside the workspace in a temporary project. It type-checks [the consumer](../../tests/consumer/index.ts) with strict NodeNext settings and runs a mock job through the usage plugin. The install may need registry access to resolve dependencies. The job needs no provider key.

For schema changes, run `pnpm --filter @dimah-agent/example-with-nextjs db:generate` and format the generated file. Check the version and table names in the database setup guide. Verify overlapping reservations and duplicate settlement with independent PostgreSQL connections as well as the local test databases.

CI runs the connection pool tests on PostgreSQL 18. To include them locally, set `DIMAH_AGENT_TEST_POSTGRES_URL` to a disposable database before running `pnpm test`. The test role needs permission to create schemas. Each test creates and removes its own schema.

## Prepare a release

After a successful push CI run at the tip of `main`, Publish runs `pnpm tegami version` for pending entries. Tegami opens or updates the branch `tegami-version-packages-main`. Allow Actions to create pull requests and keep the default workflow token read-only. Approve the bot's CI run if GitHub requests it.

Review both manifests, the exact server peer version, the generated changelogs and `.tegami/publish-lock.yaml`. Merge the version PR after checks pass. Merging does not publish to npm.

## First npm setup

Do this only when ready to create public packages. Use an npm account with publish access to the `@dimah-agent` scope and a current npm CLI with `npm trust`. In a clean checkout of the versioned commit, run `npm whoami` and `pnpm tegami npm pretrust --dry-run` first.

With explicit release authorization, run `pnpm tegami npm pretrust`. This publishes empty placeholders under the `temp` tag and registers trusted publishers. Verify both packages on npm against `dimah-kz/dimah-agent` and `publish.yml`. If Tegami updates the publish lock, include its generated changes in a reviewed PR. Never edit it manually. Follow [npm's trusted publishing guide](https://docs.npmjs.com/trusted-publishers/) for the first-publish deadline.

## Publish a reviewed version

1. Wait for successful push CI on the current `main` commit. Confirm that there are no pending changelogs.
2. In [Actions → Publish](https://github.com/dimah-kz/dimah-agent/actions/workflows/publish.yml), choose `main`, enter the exact package version and leave dry run enabled. Verify the release plan and packed files.
3. After release approval, run the same workflow with dry run disabled. Only this job uses the `npm` environment and OIDC. Keep the environment restricted to `main`. Do not add a long-lived npm token.
4. Verify the two npm `latest` versions, the matching server peer dependency, provenance and the grouped `dimah-agent@<version>` GitHub release. If a partial publish fails, inspect the registry and rerun the same reviewed plan before preparing another version.
