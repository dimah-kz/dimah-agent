# @dimah-agent/server

A TypeScript backend for named agents built on the [Vercel AI SDK](https://ai-sdk.dev/).
Define the model and tool permissions once. Stream chat with `agents.handler`
and run the same agent in a background job with `agents.api.generate`.

```bash
npm i @dimah-agent/server ai@^7.1.15 @ai-sdk/openai
```

## Define a support agent

Use Node.js 24+ and set `OPENAI_API_KEY` on the server. Create
`lib/agents.ts` with your existing [Better Auth session](https://agent.dimah.dev/docs/quickstart)
or another session lookup that returns a user with an `id` or `null`.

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
      maxOutputTokens: 1024,
      timeoutMs: 30000,
    },
  },
});
```

Signed-in users can now run `support`. The agent has no tools yet.
Add [`connect` and `policy`](https://agent.dimah.dev/docs/tools) to
let it perform actions on the user's behalf.

## Stream a reply

```ts
// app/api/agent/[...path]/route.ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;
```

Point `DefaultChatTransport` at `/api/agent/support`. The
[quickstart](https://agent.dimah.dev/docs/quickstart) includes a complete
`useChat` page.

To [regenerate a reply](https://agent.dimah.dev/docs/handler#regenerate-an-answer),
pass its assistant ID to `regenerate({ messageId })` or supply a stable
`body.operationId`. Use [`chat.onEnd`](https://agent.dimah.dev/docs/chat-history)
to save the reply and its server-generated ID. Control which parts reach
the browser with `chat.sendSources` and `chat.sendReasoning`.

The server rejects browser system messages. Load trusted history in
`prepareMessages`. To [continue a tool call](https://agent.dimah.dev/docs/chat-history#continue-a-tool-call),
verify the pending action and supply a stable operation ID.

## Run a job

When a ticket closes, pass its owner and saved conversation to the same
`support` agent. Keep `jobId` stable across retries.

```ts
const { attemptId, text, usage } = await agents.api.generate({
  agent: "support",
  subject: { id: userId },
  prompt: "Summarize this ticket:\n" + transcript,
  idempotencyKey: jobId,
  abortSignal: AbortSignal.timeout(20000),
});
```

For [structured results](https://agent.dimah.dev/docs/generate), pass an
AI SDK `output` specification such as `Output.object({ schema })` in the
job. Read the validated value from `result.output`. A parsing failure still
settles reported usage.

TypeScript infers job names from the agent keys and the job subject from
`resolveSubject`. The [plugin factory](https://agent.dimah.dev/docs/plugins)
also infers the subject for inline usage callbacks. Configure `resolveContext`
to load trusted app data once per chat attempt. Jobs then supply a `context`
value of the same type.

## Access and limits

Use [`authorize`](https://agent.dimah.dev/docs/agents#agent-access) to
check access before loading history, reserving credits, or opening tools.
For example, `authorize: ({ trigger }) => trigger === "generate"` allows
only jobs. A denial returns `403 AGENT_FORBIDDEN`.

The agent's `maxOutputTokens` caps each step, even when `prepareStep`
changes the model. Use `stopWhen` to end the loop early,
`toolCallConcurrency` to limit parallel calls, and `maxRetries` to control
provider retries.

## Troubleshooting

Set [`onError`](https://agent.dimah.dev/docs/errors) on the instance to observe
failures after a stream starts. The `x-dimah-attempt-id` header and job
`attemptId` identify individual attempts.

Add [`@dimah-agent/usage`](https://agent.dimah.dev/docs/usage) for credit
reservations and duplicate turn checks across both entry points.
