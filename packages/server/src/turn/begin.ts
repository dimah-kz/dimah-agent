import {
  generateText,
  streamText,
  type OutputInterface,
  type UIMessage,
} from "ai";
import type {
  AgentPlugin,
  AgentSubject,
  StepUsage,
  TurnContext,
} from "../plugin/types";
import type {
  BeginInput,
  GenerateInput,
  GenerateOutcome,
  StreamInput,
} from "./types";
import { agentError } from "../error";
import { chatPrompt, prepareChat } from "./messages";
import { chatResponse } from "./chat";
import { saveJobResult } from "./generate";
import { streamLifecycle } from "./stream";
import { finalizer } from "./finalize";
import { usageFromSteps } from "./usage";
import { sdkSettings } from "./settings";
import { setupDeadline, lookup, connectTools } from "./setup";
import { admit, commitAdmission } from "./hooks";

export function begin<Subject extends AgentSubject, Context>(
  input: BeginInput<Subject, Context> & StreamInput,
): Promise<Response>;
export function begin<
  Subject extends AgentSubject,
  Context,
  Spec extends OutputInterface | undefined,
>(
  input: BeginInput<Subject, Context> & GenerateInput<Spec>,
): Promise<GenerateOutcome<Spec>>;
export async function begin<Subject extends AgentSubject, Context>(
  input: BeginInput<Subject, Context> & (StreamInput | GenerateInput),
): Promise<Response | GenerateOutcome<OutputInterface | undefined>> {
  const { agent, attempt } = input;
  const { model } = agent;
  const caller = attempt.signal;
  const setup = setupDeadline(caller, agent.setupTimeoutMs);
  const abortSignal = setup.signal;
  attempt.signal = abortSignal;
  const ctx = {
    abortSignal,
    attemptId: attempt.id,
    source: input.mode === "generate" ? "job" : "chat",
    operationId: input.operationId,
    context: input.context,
    subject: input.subject,
    agent: input.agentName,
    modelId: typeof model === "string" ? model : model.modelId,
    provider: typeof model === "string" ? undefined : model.provider,
    userMessageId: input.userMessageId,
    trigger: input.trigger,
    request: input.request,
  } satisfies TurnContext<Subject, Context>;

  const admitted: AgentPlugin<Subject, Context>[] = [];
  const completed: StepUsage[] = [];
  const { finish, markStarted, connected } = finalizer(
    attempt,
    ctx,
    admitted,
    completed,
  );
  try {
    attempt.signal?.throwIfAborted();
    const authorize = agent.authorize;
    if (authorize !== undefined) {
      attempt.phase = "authorize";
      const allowed: unknown = await lookup(abortSignal, () =>
        authorize({
          abortSignal,
          subject: input.subject,
          context: input.context,
          agent: input.agentName,
          trigger: input.trigger,
          request: input.request,
        }),
      );
      if (allowed !== true) {
        throw agentError("AGENT_FORBIDDEN", "Access to this agent was denied.");
      }
      attempt.signal?.throwIfAborted();
    }
    let messages: UIMessage[] | undefined;
    if (input.mode === "stream") {
      attempt.phase = "prepareMessages";
      const chat = await lookup(abortSignal, () =>
        prepareChat(
          {
            abortSignal,
            messages: input.messages,
            subject: input.subject,
            context: input.context,
            agent: input.agentName,
            request: input.request,
            trigger: input.trigger,
          },
          agent.prepareMessages,
          input.userMessageId,
          input.operationId,
        ),
      );
      messages = chat.messages;
      ctx.operationId = chat.operationId;
    }

    await admit(input.plugins, admitted, attempt, ctx);
    const access = await connectTools(agent, attempt, ctx, connected);
    const { tools } = access;

    attempt.phase = "prepareMessages";
    const prompt =
      input.mode === "generate"
        ? { prompt: input.prompt }
        : {
            messages: await lookup(abortSignal, () =>
              chatPrompt(messages ?? input.messages, tools, input.trigger),
            ),
          };

    await commitAdmission(admitted, attempt, ctx);
    setup.stop();
    attempt.signal = caller;
    if (agent.timeoutMs !== undefined) {
      const timeout = AbortSignal.timeout(agent.timeoutMs);
      attempt.signal = attempt.signal
        ? AbortSignal.any([attempt.signal, timeout])
        : timeout;
    }
    // The SDK may fail during preparation before invoking any provider.
    // Approved tool executions may start even earlier than the first model call.
    const { settings, details } = sdkSettings({
      agent,
      attempt,
      access,
      completed,
      markStarted,
      plugins: admitted,
      ctx,
    });
    attempt.phase = "provider";
    if (input.mode === "generate") {
      const result = await generateText({
        ...settings,
        ...prompt,
        output: input.output,
        allowSystemInMessages: false,
      });
      return await saveJobResult(
        input,
        result,
        details(result.stoppedBy),
        finish,
      );
    }

    const stream = streamLifecycle(attempt, completed, finish, details);
    const result = streamText({
      ...settings,
      ...prompt,
      ...stream.callbacks,
      allowSystemInMessages: !!agent.prepareMessages,
    });
    return chatResponse({
      result,
      tools,
      chat: agent.chat || undefined,
      ctx,
      messages: messages ?? input.messages,
      attempt,
      ...stream.ui,
    });
  } catch (error) {
    await finish(usageFromSteps(completed));
    throw error;
  } finally {
    setup.stop();
  }
}
