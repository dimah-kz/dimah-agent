# Positioning

How dimah-agent introduces itself.

## Identity

| Line       | Copy                                                                                    | Where                   |
| ---------- | --------------------------------------------------------------------------------------- | ----------------------- |
| Tagline    | TypeScript backend for AI SDK agents                                                    | Site title              |
| Landing H1 | One backend for AI SDK agents.                                                          | Landing and social card |
| Summary    | Define an agent once. Run it in chat and background jobs.                               | README and social card  |
| Example    | Stream a reply with the support agent, then use the same agent to summarize the ticket. | Landing and overview    |

Lead with the shared agent. The server chooses the model and checks tool
permissions on every step. The AI SDK runs the turn. The optional usage
plugin reserves credits in the app's database before the model runs.

## Better Auth

Use [The Better Auth architecture, for agents](https://agent.dimah.dev/docs#if-you-know-better-auth)
in a badge above the headline. Explain the similarity with one instance, `handler`
for HTTP, `api` for direct calls and plugins. The app supplies its own auth.

Keep the product title and npm keywords independent of Better Auth. Name
it in a guide's title when the guide shows an integration, as the Next.js
quickstart does with `auth.api.getSession`.

## Creator quote

The [overview](../../apps/docs/content/docs/index.mdx#why-i-built-dimah-agent)
explains why tool permissions live on the agent. The landing page, README
and introductory blog post quote the closing paragraph. Keep those excerpts
in sync when editing the note.

## Words

| Say                                    | Not                       |
| -------------------------------------- | ------------------------- |
| Named agents, server backend, the turn | Agent framework, chat SDK |
| Built on the AI SDK                    | Replaces the AI SDK       |
