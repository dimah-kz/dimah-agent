import type { StoppedBy, streamText } from "ai";
import type { AgentSubject, StepUsage } from "../plugin/types";
import type { Attempt } from "./attempt";
import type { Finish } from "./finalize";
import type { TurnDetails } from "./types";
import { usageFromSteps } from "./usage";

type StreamCallbacks = Pick<
  Parameters<typeof streamText>[0],
  "onEnd" | "onAbort" | "onError" | "onStepError"
>;

export function streamLifecycle<S extends AgentSubject>(
  attempt: Attempt<S>,
  completed: readonly StepUsage[],
  finish: Finish,
  details: (stoppedBy?: StoppedBy) => TurnDetails,
) {
  let reported = false;
  let stoppedBy: StoppedBy | undefined;
  function reportStreamFailure(error: unknown) {
    if (!reported) attempt.report(error, attempt.phase, attempt.pluginId);
    reported = true;
  }
  const onDrained = () => finish(usageFromSteps(completed));
  const callbacks: StreamCallbacks = {
    onEnd(event) {
      stoppedBy = event.stoppedBy;
      // A failing loop callback can leave the previous step's finish
      // reason and empty totals. Keep the work already reported.
      if (event.finishReason === "error" || attempt.phase !== "provider")
        return onDrained();
      return finish(event.usage);
    },
    onAbort(event) {
      reportStreamFailure(event.reason);
      return onDrained();
    },
    // An error part can precede a final usage event.
    onError: ({ error }) => reportStreamFailure(error),
    onStepError: ({ error }) => reportStreamFailure(error),
  };
  return {
    callbacks,
    ui: { details: () => details(stoppedBy), reportStreamFailure, onDrained },
  };
}
