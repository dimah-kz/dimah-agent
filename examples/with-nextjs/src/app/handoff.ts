"use server";

import { isAgentError } from "@dimah-agent/server";
import { headers } from "next/headers";
import { getAgents } from "@/lib/agents";
import { auth } from "@/lib/auth";
import { appDb, turnLabel } from "@/lib/replies";

export async function runHandoff(replyId: string) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (
    !session?.user ||
    typeof replyId !== "string" ||
    !replyId ||
    replyId.length > 200
  )
    return { error: "Sign in and select a saved reply." };

  const subject = { id: session.user.id };
  const db = appDb();
  const reply = await db
    .selectFrom("replies")
    .select("text")
    .where("subject", "=", subject.id)
    .where("id", "=", replyId)
    .executeTakeFirst();
  if (!reply?.text.trim())
    return { error: "This turn has no saved text to summarize." };

  // This is the same call a queue worker makes on each delivery.
  const agents = await getAgents();
  const operationId = "handoff:" + replyId;
  try {
    const existing = await agents.usage.getOperation({
      subjectId: subject.id,
      agent: "support",
      trigger: "generate",
      operationId,
    });
    if (existing) {
      if (existing.status !== "settled")
        return { error: "The first attempt is still open. Retry shortly." };
      const saved = await db
        .selectFrom("handoffs")
        .select(["text", "details"])
        .where("attempt", "=", existing.attemptId)
        .executeTakeFirst();
      if (!saved)
        return { error: "The charge settled without a saved handoff." };
      return {
        text: saved.text,
        details: saved.details,
        attemptId: existing.attemptId,
        recovered: true,
      };
    }

    const result = await agents.api.generate({
      agent: "support",
      subject,
      idempotencyKey: operationId,
      prompt:
        "Write a one-sentence shift handoff for this support reply.\n" +
        reply.text,
      async onResult(saved) {
        await db
          .insertInto("handoffs")
          .values({
            attempt: saved.attemptId,
            text: saved.text,
            details: turnLabel(saved),
          })
          .onConflict((c) => c.column("attempt").doNothing())
          .execute();
      },
    });
    return {
      text: result.text,
      details: turnLabel(result),
      attemptId: result.attemptId,
      recovered: false,
    };
  } catch (error) {
    if (!isAgentError(error)) throw error;
    const wait = error.retryAfterSeconds;
    return { error: wait ? `${error.code} · Retry in ${wait}s.` : error.code };
  }
}
