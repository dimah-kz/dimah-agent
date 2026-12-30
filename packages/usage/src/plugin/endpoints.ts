import { createAgentEndpoint } from "@dimah-agent/server";
import { z } from "zod";
import { usageError } from "../store/credits";
import { isUsageId } from "../schema/identifiers";
import type { UsageApi } from "./api";

export function usageEndpoints(
  api: UsageApi,
  canReadBudget: (input: {
    subject: { id: string };
    id: string;
  }) => boolean | Promise<boolean>,
): Record<string, ReturnType<typeof createAgentEndpoint>> {
  return {
    budget: createAgentEndpoint(
      "/usage/budget",
      {
        method: "GET",
        query: z.object({ id: z.string().refine(isUsageId) }),
      },
      async (ctx) => {
        const { id } = ctx.query;
        const allowed: unknown = await canReadBudget({
          subject: ctx.subject,
          id,
        });
        if (allowed !== true) {
          throw usageError("FORBIDDEN", "This budget is not readable.");
        }
        return api.budget({ id });
      },
    ),
  };
}
