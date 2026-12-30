import type { Attempt } from "./attempt";
import type {
  AgentPlugin,
  AgentSubject,
  SettleContext,
  TurnContext,
} from "../plugin/types";

/** Every admitted plugin gets a chance to finish, even if an earlier hook fails. */
export async function finishHooks<Subject extends AgentSubject, Context>(
  plugins: readonly AgentPlugin<Subject, Context>[],
  ctx: TurnContext<Subject, Context>,
  outcome: "release" | "abandon" | Pick<SettleContext, "usage" | "steps">,
  onFailure: (error: unknown, pluginId: string) => void,
): Promise<void> {
  const list = typeof outcome === "string" ? plugins.toReversed() : plugins;
  for (const { id, hooks } of list) {
    try {
      if (typeof outcome === "string") {
        await hooks?.[outcome]?.(ctx);
      } else {
        // Only copy billing data. Request, signals and app context retain identity.
        await hooks?.settle?.({ ...ctx, ...structuredClone(outcome) });
      }
    } catch (error) {
      onFailure(error, id);
    }
  }
}

export async function admit<S extends AgentSubject, C>(
  plugins: readonly AgentPlugin<S, C>[],
  admitted: AgentPlugin<S, C>[],
  attempt: Attempt<S>,
  ctx: TurnContext<S, C>,
) {
  // Always register a successful write before checking for cancellation.
  attempt.phase = "admit";
  for (const plugin of plugins) {
    attempt.signal?.throwIfAborted();
    attempt.pluginId = plugin.id;
    await plugin.hooks?.admit?.(ctx);
    admitted.push(plugin);
    attempt.pluginId = undefined;
  }

  attempt.signal?.throwIfAborted();
}

export async function commitAdmission<S extends AgentSubject, C>(
  admitted: readonly AgentPlugin<S, C>[],
  attempt: Attempt<S>,
  ctx: TurnContext<S, C>,
) {
  attempt.phase = "beforeProvider";
  for (const plugin of admitted) {
    attempt.signal?.throwIfAborted();
    attempt.pluginId = plugin.id;
    await plugin.hooks?.beforeProvider?.(ctx);
    attempt.pluginId = undefined;
  }
  attempt.signal?.throwIfAborted();
  const owner = admitted.find((plugin) => plugin.hooks?.commitAdmission);
  if (owner) {
    attempt.pluginId = owner.id;
    await owner.hooks?.commitAdmission?.(ctx);
    attempt.pluginId = undefined;
  }
  attempt.signal?.throwIfAborted();
}
