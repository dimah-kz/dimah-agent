import { addAbortListener } from "node:events";
import { filterTools } from "./tools";
import { limitTools } from "./tool-limits";
import type { AgentSubject, TurnContext } from "../plugin/types";
import type { Attempt } from "./attempt";
import type { AgentConnection, AgentDefinition, ToolContext } from "./types";

/** Stop the setup clock before the SDK starts, including for clients that
 * keep a reference to the signal for the lifetime of their connection. */
export function setupDeadline(
  caller: AbortSignal | undefined,
  timeoutMs?: number,
) {
  const controller = new AbortController();
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          controller.abort(
            new DOMException("Turn setup timed out.", "TimeoutError"),
          );
        }, timeoutMs).unref();
  return {
    signal: caller
      ? AbortSignal.any([caller, controller.signal])
      : controller.signal,
    stop: () => clearTimeout(timer),
  };
}

/** Only detach app lookups. A reservation write must complete before rollback. */
export async function lookup<T>(
  signal: AbortSignal,
  run: () => T | Promise<T>,
  disposeLate?: (value: T) => Promise<void>,
): Promise<T> {
  signal.throwIfAborted();
  const cancelled = Promise.withResolvers<never>();
  const listener = addAbortListener(signal, () =>
    cancelled.reject(signal.reason),
  );
  try {
    const work = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return run();
    });
    try {
      return await Promise.race([work, cancelled.promise]);
    } catch (error) {
      if (disposeLate && signal.aborted) {
        void work.then(disposeLate, () => undefined);
      }
      throw error;
    }
  } finally {
    listener[Symbol.dispose]();
  }
}

export async function closeConnection<S extends AgentSubject>(
  attempt: Attempt<S>,
  connection?: AgentConnection,
) {
  try {
    await connection?.close?.();
  } catch (error) {
    attempt.report(error, "close");
  }
}

/** Only expose the turn fields shared by policy, step routing and local tools. */
export function toolContext<S extends AgentSubject, C>(
  ctx: TurnContext<S, C>,
  abortSignal: AbortSignal,
): ToolContext<S, C> {
  return {
    subject: ctx.subject,
    context: ctx.context,
    agent: ctx.agent,
    source: ctx.source,
    trigger: ctx.trigger,
    attemptId: ctx.attemptId,
    operationId: ctx.operationId,
    userMessageId: ctx.userMessageId,
    abortSignal,
  };
}

export async function connectTools<S extends AgentSubject, C>(
  agent: AgentDefinition<S, C>,
  attempt: Attempt<S>,
  ctx: TurnContext<S, C> & { abortSignal: AbortSignal },
  connected: (connection: AgentConnection) => void,
) {
  const { abortSignal } = ctx;
  attempt.phase = "connect";
  const { connect, policy: resolvePolicy } = agent;
  const turn = toolContext(ctx, abortSignal);
  const connection = connect
    ? await lookup(
        abortSignal,
        () => connect({ ...turn, request: ctx.request }),
        (late) => closeConnection(attempt, late),
      )
    : { tools: {} };
  connected(connection);
  abortSignal.throwIfAborted();
  attempt.phase = "policy";
  const policy = resolvePolicy
    ? await lookup(abortSignal, () => resolvePolicy(turn))
    : { tools: [] };
  return limitTools(filterTools(connection.tools, policy.tools), policy);
}
