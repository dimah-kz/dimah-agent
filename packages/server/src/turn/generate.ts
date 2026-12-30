import type { generateText } from "ai";
import type { AgentSubject } from "../plugin/types";
import type { Attempt } from "./attempt";
import type { Finish } from "./finalize";
import type { GenerateInput, TurnDetails } from "./types";

/** Reading structured output can throw even though the provider has billed us. */
export async function saveJobResult<S extends AgentSubject>(
  { attempt, output, onResult }: GenerateInput & { attempt: Attempt<S> },
  result: Pick<
    Awaited<ReturnType<typeof generateText>>,
    "text" | "usage" | "output" | "finishReason"
  >,
  details: TurnDetails,
  finish: Finish,
) {
  let saved = false;
  try {
    const response = {
      attemptId: attempt.id,
      text: result.text,
      finishReason: result.finishReason,
      ...details,
      ...(output && { output: result.output }),
    };
    if (onResult) {
      attempt.phase = "onResult";
      await onResult({
        ...response,
        stopReasons: structuredClone(details.stopReasons),
      });
      attempt.phase = "provider";
    }
    saved = true;
    return { ...response, usage: result.usage };
  } finally {
    // Surface a settlement failure only when there is no earlier error to keep.
    await finish(result.usage, saved);
  }
}
