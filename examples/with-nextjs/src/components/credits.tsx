import { useEffect, useState } from "react";
import type { BudgetSnapshot } from "@dimah-agent/usage";
import { getActivity } from "@/app/activity";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  MONTHLY_LIMIT,
  monthBudget,
  TURN_HOLD,
  REQUEST_LIMIT,
  WINDOW_SECONDS,
} from "@/lib/session";

export function Credits({
  userId,
  status,
  revision,
  replyId,
}: {
  userId: string;
  status: string;
  revision: number;
  replyId?: string;
}) {
  const [budget, setBudget] = useState<BudgetSnapshot | null>(null);
  const [activity, setActivity] =
    useState<Awaited<ReturnType<typeof getActivity>>>(null);
  const reserved = (budget?.openHolds ?? 0) * TURN_HOLD;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const id = encodeURIComponent(monthBudget(userId));
    async function load() {
      try {
        const response = await fetch(`/api/agent/usage/budget?id=${id}`, {
          signal,
        });
        const snapshot = response.ok
          ? ((await response.json()) as BudgetSnapshot)
          : null;
        if (!signal.aborted) setBudget(snapshot);
      } catch {
        if (!signal.aborted) setBudget(null);
      }
    }
    void load();
    return () => controller.abort();
  }, [userId, status, revision]);

  useEffect(() => {
    if (status === "submitted" || status === "streaming") return;
    let current = true;
    void getActivity(replyId).then(
      (result) => {
        if (current) setActivity(result);
      },
      () => {
        if (current) setActivity(null);
      },
    );
    return () => {
      current = false;
    };
  }, [userId, replyId, status, revision]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shared credits</CardTitle>
        <CardDescription>
          Chat and jobs each reserve {TURN_HOLD} credits.
        </CardDescription>
      </CardHeader>
      <CardContent aria-live="polite">
        <dl className="grid grid-cols-[1fr_auto] gap-2 text-sm tabular-nums [&_dd]:text-right">
          <dt>Available</dt>
          <dd>
            {budget ? (budget.limit ? budget.remaining : MONTHLY_LIMIT) : "—"} /{" "}
            {MONTHLY_LIMIT}
          </dd>
          <dt>Reserved</dt>
          <dd>{budget ? reserved : "—"}</dd>
          <dt>Settled</dt>
          <dd>{budget ? budget.used - reserved : "—"}</dd>
          <dt>Above reservation</dt>
          <dd>
            {activity
              ? `${activity.overHoldCredits} in ${activity.overHoldCount} turns`
              : "—"}
          </dd>
          <dt>Kept at expiry</dt>
          <dd>
            {activity
              ? `${activity.expiredLiableCredits} in ${activity.expiredLiableCount} turns`
              : "—"}
          </dd>
        </dl>
        {activity?.details && status === "ready" ? (
          <p className="mt-3 border-t pt-3 text-sm">
            Last chat · {activity.details}
          </p>
        ) : null}
      </CardContent>
      <CardFooter className="flex-col items-start gap-1 border-t">
        <Badge variant="outline">
          {REQUEST_LIMIT} requests per {WINDOW_SECONDS}s
        </Badge>
        <CardDescription>
          Try overlapping turns twice in one window to see the rate limit.
        </CardDescription>
      </CardFooter>
    </Card>
  );
}
