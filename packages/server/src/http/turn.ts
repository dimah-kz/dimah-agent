import { begin } from "../turn/begin";
import type { AgentDefinition } from "../turn/types";
import { Attempt, type ErrorHandler } from "../turn/attempt";
import { agentError } from "../error";
import type { AgentPlugin, AgentSubject } from "../plugin/types";
import { readChatBody, userMessageId } from "./request";

export async function runTurn<Subject extends AgentSubject, Context>(options: {
  request: Request;
  agentName: string;
  resolveSubject: (ctx: {
    request: Request;
  }) => Promise<Subject | null> | Subject | null;
  resolveContext?: (input: {
    request: Request;
    subject: Subject;
    agent: string;
  }) => Context | Promise<Context>;
  agents: ReadonlyMap<string, AgentDefinition<Subject, Context>>;
  plugins: readonly AgentPlugin<Subject, Context>[];
  onError?: ErrorHandler<Subject>;
}): Promise<Response> {
  const attempt = new Attempt(options.agentName, options.onError);
  attempt.signal = options.request.signal;
  return attempt.run(async () => {
    attempt.phase = "resolveSubject";
    const subject = await options.resolveSubject({ request: options.request });
    if (!subject?.id) {
      throw agentError("SUBJECT_REQUIRED", "Sign in to start this turn.");
    }
    attempt.subject = subject;
    attempt.phase = "request";
    let agentName: string;
    try {
      agentName = decodeURIComponent(options.agentName);
    } catch {
      throw agentError("AGENT_UNKNOWN", "The agent name is invalid.");
    }
    attempt.agent = agentName;
    const agent = options.agents.get(agentName);
    if (!agent) {
      throw agentError("AGENT_UNKNOWN", `Unknown agent: ${agentName}`);
    }
    const body = await readChatBody(options.request);
    if (body.trigger === "resume-stream") {
      throw agentError(
        "STREAM_NOT_RESUMABLE",
        "This turn cannot resume a stream.",
      );
    }
    const messageId = userMessageId(body.messages);
    attempt.phase = "resolveContext";
    const context = await options.resolveContext?.({
      request: options.request,
      subject,
      agent: agentName,
    });
    if (options.resolveContext && context == null) {
      throw agentError(
        "CONFIGURATION_ERROR",
        "The server could not resolve turn context.",
      );
    }
    return begin({
      attempt,
      subject,
      agentName,
      agent,
      plugins: options.plugins,
      context: context as Context,
      userMessageId: messageId,
      operationId: body.operationId ?? messageId,
      trigger: body.trigger,
      request: options.request,
      messages: body.messages,
      mode: "stream",
    });
  });
}
