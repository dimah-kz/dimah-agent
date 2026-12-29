# Product docs

Rules for `apps/docs/content/docs/`.

## Navigation

One sidebar. No package tabs.

Order: Overview, Quickstart, The turn, then Server pages, then Usage.

## Voice

- First sentence says what the page is.
- Code before extra prose.
- No origin story, no marketing adjectives, no filler next-step lists.
- Tables for options and error codes.

## Frontmatter

- `title`: short noun phrase.
- `metaTitle`: optional descriptive title for search and sharing. Include the task or API and omit the site name.
- `description`: one sentence, ends with a period.
- `keywords`: optional list of specific terms covered by the page. The site adds the project name, Vercel AI SDK and TypeScript.

## Production deployments

Vercel builds `apps/docs` on every push to `main`. It updates [agent.dimah.dev](https://agent.dimah.dev) only after the build and the [CI job](../../.github/workflows/ci.yml) named `Check` pass for the same commit.

In the `dimah-agent` project, keep **Skip deployment** off under **Build and Deployment → Root Directory**. The [ignored build step](../../apps/docs/vercel.json) runs `turbo-ignore` only on other branches. If you rename `Check`, update both the GitHub branch rule and the Vercel production Deployment Check.
