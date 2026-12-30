"use server";

import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getAgents } from "@/lib/agents";
import { appDb } from "@/lib/replies";
import { monthBudget } from "@/lib/session";

/** Only show the caller's own totals and saved reply. Server reads skip canReadBudget. */
export async function getActivity(replyId?: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) return null;
  const subjectId = session.user.id;
  const agents = await getAgents();
  const summary = await agents.usage.summary({
    budgetId: monthBudget(subjectId),
    subjectId,
  });
  const reply =
    typeof replyId === "string" && replyId.length <= 200
      ? await appDb()
          .selectFrom("replies")
          .select("details")
          .where("subject", "=", subjectId)
          .where("id", "=", replyId)
          .executeTakeFirst()
      : undefined;
  return {
    details: reply?.details,
    overHoldCount: summary.overHoldCount,
    overHoldCredits: summary.overHoldCredits,
    expiredLiableCount: summary.expiredLiableCount,
    expiredLiableCredits: summary.expiredLiableCredits,
  };
}
