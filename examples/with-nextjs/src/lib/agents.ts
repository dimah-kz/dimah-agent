import { createMCPClient } from "@ai-sdk/mcp";
import { rateLimit } from "@dimah-agent/rate-limit";
import {
  createRateLimitTable,
  kyselyRateLimitStore,
} from "@dimah-agent/rate-limit/kysely";
import { dimahAgent } from "@dimah-agent/server";
import { usage } from "@dimah-agent/usage";
import { auth } from "./auth";
import { usageClient } from "./db";
import { ensureExample } from "./ensure";
import { mcpHandler } from "./mcp-server";
import { mcpToken } from "./mcp-token";
import { exampleModel } from "./model";
import {
  monthBudget,
  MONTHLY_LIMIT,
  REQUEST_LIMIT,
  TURN_HOLD,
  WINDOW_SECONDS,
} from "./session";
import { appDb, saveReply, turnLabel } from "./replies";

const globalForAgents = globalThis as typeof globalThis & {
  agents?: ReturnType<typeof createAgents>;
};

async function createAgents() {
  await ensureExample();
  const client = await usageClient();
  const limits = appDb();
  await createRateLimitTable(limits);
  return dimahAgent({
    async resolveSubject({ request }) {
      const session = await auth.api.getSession({ headers: request.headers });
      return session ? { id: session.user.id } : null;
    },
    agents: {
      support: {
        model: exampleModel(),
        instructions:
          "You are the support agent. Use search_code when available. Keep replies brief. You cannot open issues.",
        chat: {
          onEnd(event) {
            if (event.outcome.status === "completed")
              return saveReply(
                event.subject.id,
                event.responseMessage,
                turnLabel(event),
              );
          },
        },
        async connect({ subject, abortSignal, source }) {
          if (source === "job") return { tools: {} };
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
        policy: ({ source }) =>
          source === "chat"
            ? { tools: ["search_code"], toolLimits: { search_code: 1 } }
            : { tools: [] },
      },
    },
    plugins: [
      rateLimit({
        store: kyselyRateLimitStore(limits),
        rules: ({ subject }) => [
          {
            key: subject.id,
            limit: REQUEST_LIMIT,
            windowMs: WINDOW_SECONDS * 1000,
          },
        ],
      }),
      usage({
        client,
        quote: ({ subject }) => ({
          hold: TURN_HOLD,
          budgets: [{ id: monthBudget(subject.id), limit: MONTHLY_LIMIT }],
        }),
        toCredits: ({ usage: tokens }) =>
          (tokens.inputTokens ?? 0) + (tokens.outputTokens ?? 0) * 4,
        stopWhen: ({ spentCredits, heldCredits }) =>
          spentCredits >= heldCredits,
        canReadBudget: ({ subject, id }) => id === monthBudget(subject.id),
      }),
    ],
  });
}

export function getAgents() {
  globalForAgents.agents ??= createAgents();
  return globalForAgents.agents;
}
