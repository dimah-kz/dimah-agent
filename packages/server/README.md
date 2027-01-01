# @dimah-agent/server

Run the same [Vercel AI SDK](https://ai-sdk.dev/) agent in a streaming
chat and a background job. Define its model, instructions, and tool
permissions once in TypeScript. The browser only needs the agent's URL.

[Quickstart](https://agent.dimah.dev/docs/quickstart) · [Server options](https://agent.dimah.dev/docs/agents) · [Next.js example](https://github.com/dimah-kz/dimah-agent/tree/main/examples/with-nextjs)

## Install

Use Node.js 24 or later. This example adds a support chat to a Next.js
App Router project. It uses OpenAI and reads your existing
[Better Auth session](https://www.better-auth.com/docs/concepts/session-management).
You can use another AI SDK provider or session library.

```bash
npm i @dimah-agent/server ai@^7.1.15 @ai-sdk/openai @ai-sdk/react
```

## Define a support agent

Set `OPENAI_API_KEY` on the server and create `lib/agents.ts`. The key
`support` is the name you'll use in both chat and jobs.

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
      instructions: "Help with support tickets. Keep replies brief.",
      maxOutputTokens: 1024,
      timeoutMs: 30000,
    },
  },
});
```

Your app supplies `auth`. Return `null` from `resolveSubject` to stop a
signed-out request with `401 SUBJECT_REQUIRED`. To restrict this agent
to a particular team, add an [`authorize` check](https://agent.dimah.dev/docs/agents#agent-access).

## Stream a reply

Export the [handler](https://agent.dimah.dev/docs/handler) once for all
your agents.

```ts
// app/api/agent/[...path]/route.ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;
```

In a client component, point the [AI SDK transport](https://ai-sdk.dev/docs/ai-sdk-ui/transport)
at the agent's URL.

```ts
"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

const transport = new DefaultChatTransport({ api: "/api/agent/support" });

export function useSupportChat() {
  return useChat({ transport });
}
```

Use `sendMessage({ text })` to submit a question and render `messages` as
the reply arrives. The [complete form](https://agent.dimah.dev/docs/quickstart#send-a-message)
shows both. To keep the conversation, [save the reply](https://agent.dimah.dev/docs/chat-history)
with `chat.onEnd` and load trusted history in `prepareMessages`.

## Summarize the ticket in a job

When the ticket closes, call `agents.api.generate` directly. A job has
no browser session, so pass the ticket owner's ID from your database.

```ts
import { agents } from "@/lib/agents";

export async function summarize(job: {
  id: string;
  userId: string;
  transcript: string;
}) {
  const { text } = await agents.api.generate({
    agent: "support",
    subject: { id: job.userId },
    prompt: "Summarize this ticket for the next shift.\n" + job.transcript,
    idempotencyKey: job.id,
  });

  return text;
}
```

Keep the same job ID across retries and save the result in your app.
The optional [usage plugin](https://agent.dimah.dev/docs/usage/holds)
checks for duplicate operations. For a summary with a typed priority,
pass an [output schema](https://agent.dimah.dev/docs/generate#structured-output).
Set [`chat: false`](https://agent.dimah.dev/docs/agents) on an agent that
only workers should run. Its name returns `404 AGENT_UNKNOWN` in chat.

A job can end with a tool result and no text. Check `finishReason`,
`stoppedBy`, `stepCount` and [`stopReasons`](https://agent.dimah.dev/docs/turn#find-out-why-the-agent-stopped)
on the result, in `onResult` or in `chat.onEnd`.

## Control what the agent can do

An agent starts with no tools. Load tools in `connect` and return the
names each caller may use in `policy`. For example, a customer can look
up an order and a support rep can also issue a refund. The server
enforces that choice on every model step. Use `source` and `trigger` in
both callbacks to [limit jobs or regenerations](https://agent.dimah.dev/docs/tools#use-different-tools-for-chat-and-jobs).

Use `maxToolCalls` in `policy` to limit total server executions per turn
and `toolLimits: { issueRefund: 1 }` to [cap a particular tool](https://agent.dimah.dev/docs/tools#limit-tool-executions).
The server checks each call before dispatch, including parallel calls.

Test the same callbacks on both paths with
[`createTestAgent`](https://agent.dimah.dev/docs/testing) from
`@dimah-agent/server/testing`. The default model runs locally.

| Task                                          | Where to start                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------ |
| Check who can view an order                   | [Tool permissions](https://agent.dimah.dev/docs/tools)                               |
| Use a customer's credentials for remote tools | [MCP connections](https://agent.dimah.dev/docs/mcp)                                  |
| Verify approval before issuing a refund       | [Tool continuations](https://agent.dimah.dev/docs/chat-history#continue-a-tool-call) |
| Record a write even if chat fails later       | [Tool receipts](https://agent.dimah.dev/docs/tools#record-tool-executions)           |
| Choose a model from trusted request data      | [Step routing](https://agent.dimah.dev/docs/agents#choose-a-model-for-a-turn)        |
| Limit tokens, steps, and run time             | [Agent options](https://agent.dimah.dev/docs/agents#agent-options)                   |
| Limit requests per user or team               | [`@dimah-agent/rate-limit`](https://agent.dimah.dev/docs/rate-limit)                 |
| Share a credit limit across chat and jobs     | [`@dimah-agent/usage`](https://www.npmjs.com/package/@dimah-agent/usage)             |

## Trace a failed request

Match the `x-dimah-attempt-id` response header or a job's `attemptId` to
your logs. Use the [error code](https://agent.dimah.dev/docs/errors) to decide
what to show the caller. Configure `onError` to catch failures that happen
after a stream starts.

In the browser, pass the chat error to
[`parseAgentError`](https://agent.dimah.dev/docs/errors#chat-errors-in-the-browser)
from `@dimah-agent/server/client`. It reads the pre-stream error code,
retry hint and optional delay without loading the server runtime.
