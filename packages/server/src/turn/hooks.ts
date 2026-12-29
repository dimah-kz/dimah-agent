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
        await hooks?.settle?.({ ...ctx, ...outcome });
      }
    } catch (error) {
      onFailure(error, id);
    }
  }
}
