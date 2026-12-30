# Next.js example

Workspace demo for `@dimah-agent/server`, `@dimah-agent/usage` and `@dimah-agent/rate-limit`. The app was created with `create-next-app` and [shadcn/ui](https://ui.shadcn.com). It depends on the workspace packages.

The browser uses `useChat`. `POST /api/agent/support` is `agents.handler`. Better Auth owns the session. `connect` opens the example MCP server with a subject token the library never sees. `policy` keeps `search_code` and drops `create_issue`. Usage tables live in in-process SQLite through Drizzle and better-sqlite3, matching the dimah-s3 local example. Production uses the app's Postgres or SQLite.

Without `OPENAI_API_KEY`, a local mock calls `search_code` so the MCP path still runs. Set `OPENAI_API_KEY` to use `gpt-4.1-mini`.

## Run

From the repo root:

```bash
pnpm install
pnpm --filter @dimah-agent/example-with-nextjs dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in as Arya.
Restarting the server resets all example data.

1. Send a chat message. The local model calls `search_code` through MCP. Watch **Reserved** rise to 110 of 200 monthly credits, then return to zero as 16 credits settle.
2. Select **Run summary job**. The server action checks the session, reads the user's saved assistant reply and runs `support` through `api.generate` without opening MCP. The local job adds 8 credits.
3. Select **Retry same job**. The worker finds the settled operation and reads the original handoff by attempt ID. The total stays at 24.
4. In a fresh 20-second window, select **Send two overlapping turns**. One reservation succeeds and the other returns `QUOTA_EXCEEDED`. Repeat in the same window to hit the three-request limit and see the retry delay.

To test the tool limit, start a fresh chat and select **Run two searches at once**.
The local model requests two searches in one step. The policy allows one
`search_code` execution. The second call gets a tool error and the turn
ends after one paid step. **Last chat** shows the reason from `chat.onEnd`.
A turn without text has no handoff to summarize.

For ordinary replies the sidebar shows how many steps ran. The handoff
stores the same details from `onResult` so retries display the original
outcome. **Above reservation** and **Kept at expiry** use the signed-in
user's monthly `usage.summary` and are normally zero with the local model.

The app stores replies and handoffs in its own in-memory SQLite tables alongside the Kysely rate counter. The limiter runs before usage, so attempts denied by the ledger count toward the request limit. Reading a saved job skips admission.

`GET /api/agent/usage/budget?id=month:<userId>:<YYYY-MM>` uses the signed-in user's ID and the UTC month. The example uses a fixed hold so it can display reserved credits from the open count. Live model costs vary.

`db/usage.ts` is the Drizzle schema `pnpm db:generate` writes. Startup creates the usage tables with `migrate()` and the auth tables with Better Auth migrations on the same SQLite connection.

Copy `.env.example` when you want a real secret or a live model. The example runs locally without it.
