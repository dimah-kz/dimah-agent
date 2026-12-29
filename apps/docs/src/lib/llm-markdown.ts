import { siteAuthor } from "./author";
import { errorCodeTableMarkdown } from "./error-code-catalog";

/** Turns MDX that only renders in the browser into Markdown. */
export function inlineMdxComponents(markdown: string): string {
  return markdown
    .replaceAll(
      /<AuthorQuote>([\s\S]*?)<\/AuthorQuote>/g,
      (_, body: string) => {
        const byline = `— [${siteAuthor.name}](${siteAuthor.url}), ${siteAuthor.title.toLowerCase()}`;
        return [...body.trim().split("\n"), "", byline]
          .map((line) => (line.trim() ? `> ${line.trim()}` : ">"))
          .join("\n");
      },
    )
    .replaceAll(
      /<ErrorCodeTable(?:\s+raisedBy="(server|usage)")?\s*\/>/g,
      (_, raisedBy?: "server" | "usage") => errorCodeTableMarkdown(raisedBy),
    );
}
