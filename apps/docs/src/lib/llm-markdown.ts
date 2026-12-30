import { dimah, founders } from "./author";
import { errorCodeTableMarkdown } from "./error-code-catalog";

/** Turns MDX that only renders in the browser into Markdown. */
export function inlineMdxComponents(markdown: string): string {
  return markdown
    .replaceAll(/^(#{2,6} .+?)(?: \[step\])? \[#[^\]]+\]$/gm, "$1")
    .replaceAll(/^<\/?Cards>\n?/gm, "")
    .replaceAll(
      /<Founders\s*\/>/g,
      () =>
        `Founded by ${founders.map(({ name, url }) => `[${name}](${url})`).join(" and ")}.`,
    )
    .replaceAll(
      /<Card\s+title="([^"]+)"\s+href="([^"]+)"\s+description="([^"]+)"\s*\/>/g,
      "- [$1]($2) — $3",
    )
    .replaceAll(
      /<AuthorQuote>([\s\S]*?)<\/AuthorQuote>/g,
      (_, body: string) => {
        const byline = `— [${dimah.name}](${dimah.url}), ${dimah.title.toLowerCase()}`;
        return [...body.trim().split("\n"), "", byline]
          .map((line) => (line.trim() ? `> ${line.trim()}` : ">"))
          .join("\n");
      },
    )
    .replaceAll(
      /<ErrorCodeTable(?:\s+raisedBy="(server|usage|rate-limit)")?\s*\/>/g,
      (_, raisedBy?: "server" | "usage" | "rate-limit") =>
        errorCodeTableMarkdown(raisedBy),
    );
}
