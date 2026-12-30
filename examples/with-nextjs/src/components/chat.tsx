"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import {
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  CopyIcon,
  MessageCircleDashedIcon,
  MessageSquareIcon,
  RefreshCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Credits } from "@/components/credits";
import { Handoff } from "@/components/handoff";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import {
  Message,
  MessageContent,
  MessageFooter,
} from "@/components/ui/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import {
  DEMO_EMAIL,
  DEMO_NAME,
  DEMO_PASSWORD,
  PARALLEL_SEARCH,
} from "@/lib/session";

interface ChatUser {
  id: string;
  name: string;
}

const suggestions = [
  "What does this agent do?",
  "Search the repository for credit hold",
  PARALLEL_SEARCH,
];

function turnError(error: Error) {
  try {
    const body = JSON.parse(error.message) as {
      message?: string;
      code?: string;
      retryAfterSeconds?: number;
    };
    if (body.retryAfterSeconds)
      return `${body.code} · Retry in ${body.retryAfterSeconds}s.`;
    if (typeof body.message === "string" && body.message.length > 0) {
      return body.code ? `${body.code} · ${body.message}` : body.message;
    }
  } catch {
    // The SDK reports the response body as the error message.
  }
  return error.message;
}

function messageText(parts: { type: string; text?: string }[]) {
  return parts
    .filter((part) => part.type === "text")
    .map((part) => part.text ?? "")
    .join("");
}

function toolParts(
  parts: {
    type: string;
    state?: string;
    toolCallId?: string;
    toolName?: string;
  }[],
) {
  return parts.filter(
    (part) => part.type.startsWith("tool-") || part.type === "dynamic-tool",
  );
}

function toolLabel(part: { type: string; state?: string; toolName?: string }) {
  const name =
    part.toolName ??
    (part.type.startsWith("tool-")
      ? part.type.slice("tool-".length)
      : part.type);
  return part.state ? `${name} · ${part.state}` : name;
}

function MessageAction({
  label,
  children,
  ...props
}: ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>
        <p>{label}</p>
      </TooltipContent>
    </Tooltip>
  );
}

export function ChatApp({
  initialUser,
  modelLabel,
}: {
  initialUser: ChatUser | null;
  modelLabel: string;
}) {
  const router = useRouter();
  const user = initialUser;
  const signedIn = user !== null;
  const [revision, setRevision] = useState(0);
  const refreshBudget = () => setRevision((value) => value + 1);
  const [input, setInput] = useState("");
  const [racing, setRacing] = useState(false);
  const [raceNote, setRaceNote] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const { messages, sendMessage, regenerate, stop, status, error } = useChat({
    transport: new DefaultChatTransport({ api: "/api/agent/support" }),
  });
  const busy = status === "submitted" || status === "streaming";
  const canSend = input.trim().length > 0 && !busy;
  const reply = messages.findLast((message) => message.role === "assistant");

  useEffect(() => {
    if (!copiedId) return;
    const timeout = setTimeout(() => setCopiedId(null), 2000);
    return () => clearTimeout(timeout);
  }, [copiedId]);

  async function signIn() {
    setAuthError(null);
    const result = await authClient.signIn.email({
      email: DEMO_EMAIL,
      password: DEMO_PASSWORD,
    });
    if (result.error) {
      setAuthError(result.error.message ?? "Sign in failed.");
      return;
    }
    router.refresh();
  }

  async function signOut() {
    await authClient.signOut();
    setRaceNote(null);
    router.refresh();
  }

  function send(text: string) {
    const next = text.trim();
    if (!next || busy) return;
    setRaceNote(null);
    void sendMessage({ text: next });
    setInput("");
  }

  async function sendOverlappingTurns() {
    setRaceNote(null);
    setRacing(true);
    const sendTurn = (text: string) =>
      fetch("/api/agent/support", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger: "submit-message",
          messages: [
            {
              id: crypto.randomUUID(),
              role: "user",
              parts: [{ type: "text", text }],
            },
          ],
        }),
      });
    try {
      const responses = await Promise.all([
        sendTurn("first overlapping turn"),
        sendTurn("second overlapping turn"),
      ]);
      refreshBudget();
      const outcomes = await Promise.all(
        responses.map(async (response) => {
          const text = await response.text();
          return response.ok ? "Streamed" : turnError(new Error(text));
        }),
      );
      setRaceNote(outcomes.join(" · "));
    } catch {
      setRaceNote(
        "A request failed. Check the credit balance before retrying.",
      );
    } finally {
      setRacing(false);
      refreshBudget();
    }
  }

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-6xl flex-col gap-4 p-4 md:p-8">
      {!signedIn ? (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Support agent</CardTitle>
              <CardDescription>
                The browser sends the agent name. The server owns the model, the
                tool allow-list, and the credit hold.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Button onClick={() => void signIn()}>
                Sign in as {DEMO_NAME}
              </Button>
              {authError ? (
                <Alert variant="destructive">
                  <CircleAlertIcon />
                  <AlertTitle>Sign in failed</AlertTitle>
                  <AlertDescription>{authError}</AlertDescription>
                </Alert>
              ) : null}
            </CardContent>
          </Card>
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessageSquareIcon />
              </EmptyMedia>
              <EmptyTitle>Sign in to start a turn</EmptyTitle>
              <EmptyDescription>
                A request with no subject is denied before the model is called.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex h-[max(38rem,80svh)] min-w-0 flex-col lg:h-[max(40rem,calc(100svh-4rem))]">
            <MessageScrollerProvider autoScroll>
              <Card className="flex min-h-0 flex-1 flex-col gap-0 py-0">
                <CardHeader className="border-b py-(--card-spacing)">
                  <CardTitle>Support agent</CardTitle>
                  <CardDescription>
                    Chat can search the repository once per turn through MCP.
                  </CardDescription>
                  <CardAction>
                    <Button variant="outline" onClick={() => void signOut()}>
                      Sign out
                    </Button>
                  </CardAction>
                  <div className="col-span-full flex flex-wrap items-center gap-2 pt-2">
                    <Badge>Signed in as {user.name}</Badge>
                    <Badge variant="secondary">search_code</Badge>
                    <Badge variant="outline">{modelLabel}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex min-h-0 flex-1 flex-col overflow-hidden p-0">
                  {messages.length === 0 ? (
                    <Empty className="h-full">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <MessageCircleDashedIcon />
                        </EmptyMedia>
                        <EmptyTitle>No messages yet</EmptyTitle>
                        <EmptyDescription>
                          Send a message, or fire two overlapping turns to see
                          the second hold refused.
                        </EmptyDescription>
                      </EmptyHeader>
                      <EmptyContent>
                        <div className="flex flex-wrap justify-center gap-2">
                          {suggestions.map((suggestion) => (
                            <Button
                              key={suggestion}
                              variant="outline"
                              size="sm"
                              onClick={() => send(suggestion)}
                            >
                              {suggestion}
                            </Button>
                          ))}
                        </div>
                      </EmptyContent>
                    </Empty>
                  ) : (
                    <MessageScroller>
                      <MessageScrollerViewport>
                        <MessageScrollerContent
                          aria-busy={busy}
                          className="gap-6 p-(--card-spacing)"
                        >
                          {messages.map((message) => {
                            if (message.role === "user") {
                              return (
                                <MessageScrollerItem
                                  key={message.id}
                                  messageId={message.id}
                                  scrollAnchor
                                >
                                  <Message align="end">
                                    <MessageContent>
                                      <Bubble align="end" variant="muted">
                                        <BubbleContent>
                                          {messageText(message.parts)}
                                        </BubbleContent>
                                      </Bubble>
                                    </MessageContent>
                                  </Message>
                                </MessageScrollerItem>
                              );
                            }

                            const text = messageText(message.parts);
                            const tools = toolParts(message.parts);
                            const streaming =
                              busy && message.id === messages.at(-1)?.id;

                            return (
                              <MessageScrollerItem
                                key={message.id}
                                messageId={message.id}
                              >
                                <Message>
                                  <MessageContent className="gap-2">
                                    {tools.map((part) => (
                                      <Badge
                                        key={part.toolCallId ?? part.type}
                                        variant="outline"
                                      >
                                        {toolLabel(part)}
                                      </Badge>
                                    ))}
                                    {text ? (
                                      <p className="whitespace-pre-wrap">
                                        {text}
                                      </p>
                                    ) : streaming ? (
                                      <Marker role="status">
                                        <MarkerIcon>
                                          <Spinner />
                                        </MarkerIcon>
                                        <MarkerContent className="shimmer">
                                          Thinking...
                                        </MarkerContent>
                                      </Marker>
                                    ) : null}
                                    {text && !streaming ? (
                                      <MessageFooter className="px-0">
                                        <MessageAction
                                          label={
                                            copiedId === message.id
                                              ? "Copied"
                                              : "Copy"
                                          }
                                          onClick={() => {
                                            void navigator.clipboard
                                              .writeText(text)
                                              .then(() =>
                                                setCopiedId(message.id),
                                              )
                                              .catch(() => undefined);
                                          }}
                                        >
                                          {copiedId === message.id ? (
                                            <CheckIcon />
                                          ) : (
                                            <CopyIcon />
                                          )}
                                        </MessageAction>
                                        <MessageAction
                                          label="Retry"
                                          disabled={busy}
                                          onClick={() => {
                                            void regenerate({
                                              messageId: message.id,
                                            });
                                          }}
                                        >
                                          <RefreshCcwIcon />
                                        </MessageAction>
                                      </MessageFooter>
                                    ) : null}
                                  </MessageContent>
                                </Message>
                              </MessageScrollerItem>
                            );
                          })}
                          {status === "submitted" ? (
                            <MessageScrollerItem messageId="thinking">
                              <Marker role="status">
                                <MarkerIcon>
                                  <Spinner />
                                </MarkerIcon>
                                <MarkerContent className="shimmer">
                                  Thinking...
                                </MarkerContent>
                              </Marker>
                            </MessageScrollerItem>
                          ) : null}
                        </MessageScrollerContent>
                      </MessageScrollerViewport>
                      <MessageScrollerButton />
                    </MessageScroller>
                  )}
                </CardContent>
                {error || raceNote ? (
                  <div className="flex flex-col gap-2 px-(--card-spacing) pt-3">
                    {error ? (
                      <Alert variant="destructive">
                        <CircleAlertIcon />
                        <AlertTitle>Turn refused</AlertTitle>
                        <AlertDescription>{turnError(error)}</AlertDescription>
                      </Alert>
                    ) : null}
                    {raceNote ? (
                      <Alert>
                        <AlertTitle>Overlapping turns</AlertTitle>
                        <AlertDescription>{raceNote}</AlertDescription>
                      </Alert>
                    ) : null}
                  </div>
                ) : null}
                <CardFooter className="flex-col items-stretch gap-2">
                  <form
                    ref={formRef}
                    className="w-full"
                    onSubmit={(event) => {
                      event.preventDefault();
                      send(input);
                    }}
                  >
                    <InputGroup>
                      <InputGroupTextarea
                        value={input}
                        onChange={(event) => setInput(event.target.value)}
                        placeholder="Ask the support agent"
                        aria-label="Message"
                        disabled={busy}
                        className="min-h-14 p-3"
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.shiftKey) {
                            event.preventDefault();
                            formRef.current?.requestSubmit();
                          }
                        }}
                      />
                      <InputGroupAddon align="block-end" className="pt-1">
                        {busy ? (
                          <InputGroupButton
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            className="ml-auto rounded-full"
                            aria-label="Stop"
                            onClick={() => stop()}
                          >
                            <SquareIcon />
                          </InputGroupButton>
                        ) : (
                          <InputGroupButton
                            type="submit"
                            variant="default"
                            size="icon-sm"
                            className="ml-auto rounded-full"
                            disabled={!canSend}
                            aria-label="Send"
                          >
                            <ArrowUpIcon />
                          </InputGroupButton>
                        )}
                      </InputGroupAddon>
                    </InputGroup>
                  </form>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void sendOverlappingTurns()}
                    disabled={busy || racing}
                  >
                    Send two overlapping turns
                  </Button>
                </CardFooter>
              </Card>
            </MessageScrollerProvider>
          </div>
          <aside className="flex min-w-0 flex-col gap-4">
            <Credits
              userId={user.id}
              status={status}
              revision={revision}
              replyId={reply?.id}
            />
            <Handoff
              key={reply?.id}
              replyId={
                reply && messageText(reply.parts).trim() ? reply.id : undefined
              }
              disabled={busy || racing}
              refresh={refreshBudget}
            />
          </aside>
        </div>
      )}
    </main>
  );
}
