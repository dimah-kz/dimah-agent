import { createMCPClient } from "@ai-sdk/mcp";
import { dimahAgent } from "@dimah-agent/server";
import { usage } from "@dimah-agent/usage";
import { auth } from "./auth";
import { usageClient } from "./db";
import { ensureExample } from "./ensure";
import { mcpHandler } from "./mcp-server";
import { mcpToken } from "./mcp-token";
import { exampleModel } from "./model";
import { MONTHLY_LIMIT, TURN_HOLD } from "./session";

export { MONTHLY_LIMIT, TURN_HOLD };

export function monthBudget(subjectId: string) {
  return `month:${subjectId}`;
}

const globalForAgents = globalThis as typeof globalThis & {
  agents?: ReturnType<typeof createAgents>;
};

async function createAgents() {
  await ensureExample();
  const client = await usageClient();
  return dimahAgent({
    async resolveSubject({ request }) {
      const session = await auth.api.getSession({ headers: request.headers });
      return session ? { id: session.user.id } : null;
    },
    agents: {
      support: {
        model: exampleModel(),
        instructions:
          "You are the support agent. Use search_code to look up the repository. You cannot open issues.",
        async connect({ subject, abortSignal }) {
          const mcp = await createMCPClient({
            transport: {
              type: "http",
              url: "http://mcp.local/mcp",
              headers: { Authorization: `Bearer ${mcpToken(subject.id)}` },
              fetch: (input, init) => mcpHandler(new Request(input, init)),
            },
          });
          try {
            abortSignal.throwIfAborted();
            return { tools: await mcp.tools(), close: () => mcp.close() };
          } catch (error) {
            await mcp.close().catch(() => undefined);
            throw error;
          }
        },
        policy: () => ({ tools: ["search_code"] }),
      },
    },
    plugins: [
      usage({
        client,
        quote: ({ subject }) => ({
          hold: TURN_HOLD,
          budgets: [{ id: monthBudget(subject.id), limit: MONTHLY_LIMIT }],
        }),
        toCredits: ({ usage: tokens }) =>
          (tokens.inputTokens ?? 0) + (tokens.outputTokens ?? 0) * 4,
        canReadBudget: ({ subject, id }) => id === monthBudget(subject.id),
      }),
    ],
  });
}

export function getAgents() {
  globalForAgents.agents ??= createAgents();
  return globalForAgents.agents;
}
