import { SiBetterauth } from "@icons-pack/react-simple-icons";
import {
  ArrowRight,
  ArrowUpRight,
  Box,
  ChevronRight,
  ShieldCheck,
  Coins,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AuthorQuote } from "@/components/author-quote";
import { Founders } from "@/components/founders";
import { CachedCode } from "@/components/home/cached-code";
import { CodeTabs } from "@/components/home/code-tabs";
import { ServerArt } from "@/components/home/server-art";
import { Logo } from "@/components/logo";
import {
  appName,
  exampleUrl,
  githubRepoUrl,
  gitConfig,
  heroTitle,
  siteKeywords,
} from "@/lib/shared";

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  keywords: siteKeywords,
};

const topics = [
  {
    icon: Box,
    title: "Named agents",
    href: "/docs/agents",
    body: "Change an agent’s model or instructions without updating the chat client.",
  },
  {
    icon: ShieldCheck,
    title: "Tool permissions",
    href: "/docs/tools",
    body: "Let customers look up their orders. Give only your support team the refund tool.",
  },
  {
    icon: Coins,
    title: "Credit holds",
    href: "/docs/usage",
    body: "Reserve credits before the model runs so two requests can’t spend the same balance.",
  },
];

const examples = [
  {
    label: "agents.ts",
    code: `import { dimahAgent } from "@dimah-agent/server";
import { openai } from "@ai-sdk/openai";
import { resolveSubject, connect } from "./support";

export const agents = dimahAgent({
  resolveSubject,
  agents: {
    support: {
      model: openai("gpt-4.1-mini"),
      connect,
      policy: () => ({ tools: ["lookupOrder"] }),
    },
  },
});`,
  },
  {
    label: "route.ts",
    code: `// app/api/agent/[...path]/route.ts
import { agents } from "@/lib/agents";

export const POST = agents.handler;`,
  },
  {
    label: "chat.tsx",
    code: `"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

export function useSupportChat() {
  return useChat({
    transport: new DefaultChatTransport({
      api: "/api/agent/support",
    }),
  });
}`,
  },
  {
    label: "job.ts",
    code: `import { agents } from "@/lib/agents";

export async function summarize(
  userId: string, jobId: string, transcript: string,
) {
  const { text } = await agents.api.generate({
    agent: "support",
    subject: { id: userId },
    prompt: "Summarize this ticket:\\n" + transcript,
    idempotencyKey: jobId,
  });

  return text;
}`,
  },
];

export default function HomePage() {
  return (
    <>
      <div className="landing">
        <section className="hero" aria-labelledby="hero-heading">
          <div className="hero-copy">
            <Link
              href="/docs#if-you-know-better-auth"
              className="architecture-link"
            >
              <SiBetterauth aria-hidden title="" size={16} />
              The Better Auth architecture, for agents
              <ChevronRight aria-hidden size={14} />
            </Link>
            <h1 id="hero-heading">
              {heroTitle.lead} <br />
              <a href="https://ai-sdk.dev/">{heroTitle.sdk}</a>{" "}
              {heroTitle.subject}
              <span>.</span>
            </h1>
            <p>
              Define an agent once in TypeScript. Share its model and tool
              permissions across streaming chat and background jobs.
            </p>
            <Link href="/docs/quickstart" className="start-link">
              Get started <ArrowRight aria-hidden size={17} />
            </Link>
          </div>
          <ServerArt />
        </section>

        <nav className="topics" aria-label="Core concepts">
          {topics.map(({ icon: Icon, href, title, body }) => (
            <Link key={href} href={href} className="topic">
              <div className="flex items-center justify-between">
                <Icon
                  className="text-(--signal)"
                  strokeWidth={1.75}
                  size={24}
                  aria-hidden
                />
                <ArrowUpRight size={17} aria-hidden />
              </div>
              <h2>{title}</h2>
              <p>{body}</p>
            </Link>
          ))}
        </nav>

        <section className="example">
          <div>
            <h2>From chat to a ticket summary.</h2>
            <p>
              Stream a reply with{" "}
              <Link href="/docs/handler">
                <code>handler</code>
              </Link>
              . When the chat ends, call{" "}
              <Link href="/docs/generate">
                <code>api.generate</code>
              </Link>{" "}
              from a job. Both calls use the <code>support</code> agent and its
              tool permissions.
            </p>
            <p>
              Add the <Link href="/docs/usage">usage plugin</Link> to charge
              both calls against the same budget in your database.
            </p>
            <a
              href={exampleUrl}
              className="inline-flex items-center gap-1.5 text-sm font-medium hover:text-(--signal-ink)"
            >
              View the Next.js example <ArrowUpRight size={16} aria-hidden />
            </a>
          </div>
          <CodeTabs
            items={examples.map(({ label, code }) => ({
              label,
              code: (
                <CachedCode
                  code={code}
                  lang={label.endsWith("tsx") ? "tsx" : "ts"}
                />
              ),
            }))}
          />
        </section>

        <AuthorQuote excerpt>
          When I read an agent’s definition, I want to know who can run it and
          what it can do on their behalf.
        </AuthorQuote>
      </div>
      <footer className="site-footer">
        <div>
          <nav
            className="flex flex-wrap items-center justify-center gap-4 sm:gap-6"
            aria-label="Footer"
          >
            <Link
              href="/"
              className="flex items-center gap-2 font-semibold tracking-tight text-fd-foreground"
            >
              <Logo size={23} /> {appName}
            </Link>
            <a href={`${githubRepoUrl()}/blob/${gitConfig.branch}/LICENSE`}>
              MIT license
            </a>
            <a href={githubRepoUrl()}>GitHub</a>
          </nav>
          <Founders />
        </div>
      </footer>
    </>
  );
}
