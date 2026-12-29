# @dimah-agent/server

A TypeScript backend for named agents built on the [Vercel AI SDK](https://ai-sdk.dev/).
Define the model and tool permissions once. Stream chat with `agents.handler`
and run the same agent in a background job with `agents.api.generate`.

```bash
npm i @dimah-agent/server ai@^7.1.15 @ai-sdk/openai
```

## Define a support agent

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

Use Node.js 24+ and set `OPENAI_API_KEY` on the server. This example reads a
[Better Auth session](https://agent.dimah.dev/docs/quickstart). You can use
any session lookup that returns a caller with an `id` or `null`.
To enable [tools](https://agent.dimah.dev/docs/tools), provide both
`connect` and `policy`.

Use [`authorize`](https://agent.dimah.dev/docs/agents) on an agent to
check access before history preparation, plugin admission and tool setup.
For example, `authorize: ({ trigger }) => trigger === "generate"` allows
only jobs. A denial returns `403 AGENT_FORBIDDEN`.
The agent's `maxOutputTokens` caps each step, even when `prepareStep`
changes the model or requests a larger output. Use AI SDK `stopWhen`
conditions to stop early, `toolCallConcurrency` to bound parallel tool
execution and `maxRetries` to control provider retries.

## Stream a reply

```ts
// app/api/agent/[...path]/route.ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;
```

Point `DefaultChatTransport` at `/api/agent/support`. The
[quickstart](https://agent.dimah.dev/docs/quickstart) includes a complete
`useChat` page. Pass the target assistant ID to `regenerate({ messageId })`
or supply a stable `body.operationId` for a regeneration. Tool continuations
require [verified history](https://agent.dimah.dev/docs/handler) and an
operation ID from the app. Set `chat.onEnd` to save the assistant message
and its server-generated ID. `chat.sendSources` and `chat.sendReasoning`
control the parts sent to the browser.

## Run a job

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

The server rejects browser system messages. Use
[`prepareMessages`](https://agent.dimah.dev/docs/handler) for trusted chat history.
Set [`onError`](https://agent.dimah.dev/docs/errors) on the instance to observe
failures after a stream starts. The `x-dimah-attempt-id` header and job
`attemptId` identify individual attempts.

Add [`@dimah-agent/usage`](https://agent.dimah.dev/docs/usage) for credit
reservations and duplicate turn checks across both entry points.
