import { useState, useTransition } from "react";
import { FileTextIcon, RefreshCcwIcon } from "lucide-react";
import { runHandoff } from "@/app/handoff";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertTitle } from "@/components/ui/alert";

export function Handoff({
  replyId,
  disabled,
  refresh,
}: {
  replyId?: string;
  disabled: boolean;
  refresh: () => void;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof runHandoff>>>();
  const [error, setError] = useState<string>();
  const generated = result?.attemptId !== undefined;

  function submit() {
    if (!replyId) return;
    setError(undefined);
    start(async () => {
      try {
        const outcome = await runHandoff(replyId);
        if (outcome.error) setError(outcome.error);
        else setResult(outcome);
      } catch {
        setError("The worker did not respond. Retry the same job.");
      } finally {
        refresh();
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shift handoff</CardTitle>
        <CardDescription>
          The support agent summarizes the last saved reply in a job with no
          tools.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm" aria-live="polite">
        {generated ? (
          <>
            <p>{result.text || "The job ended without a text answer."}</p>
            <div className="flex flex-col gap-1 text-muted-foreground">
              <p>{result.details}</p>
              <p>
                {result.recovered
                  ? "Saved result · No new charge"
                  : "Saved before settlement"}
              </p>
              <code className="break-all text-xs">{result.attemptId}</code>
            </div>
          </>
        ) : (
          <p className="text-muted-foreground">
            {replyId
              ? "Retry the job to recover its result without a second charge."
              : "The job needs a text reply. Ask the agent a question to get one."}
          </p>
        )}
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>{error}</AlertTitle>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter>
        <Button
          className="w-full"
          disabled={!replyId || disabled || pending}
          onClick={submit}
        >
          {pending ? (
            <Spinner data-icon="inline-start" />
          ) : generated ? (
            <RefreshCcwIcon data-icon="inline-start" />
          ) : (
            <FileTextIcon data-icon="inline-start" />
          )}
          {generated ? "Retry same job" : "Run summary job"}
        </Button>
      </CardFooter>
    </Card>
  );
}
