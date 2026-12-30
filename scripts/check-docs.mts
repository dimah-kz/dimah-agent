import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const site = new URL(process.argv[2] ?? "http://localhost:3000");
const origins = new Set([site.origin, "https://agent.dimah.dev"]);

async function get(path: string, type = "text/markdown") {
  const response = await fetch(new URL(path, site));
  assert.equal(response.status, 200, path);
  assert(response.headers.get("content-type")?.startsWith(type), path);
  return response.text();
}

const index = await get("/llms.txt");
const full = await get("/llms-full.txt");
const pages = new Map<string, string>();
const markdown = new Map<string, string>();
let offset = 0;

// A local preview can advertise the production origin. Test its own routes.
const entries = index.matchAll(
  /\]\((https?:\/\/[^/]+\/(?:docs|blog)\S*?\.md)\)/g,
);
for (const [, href] of entries) {
  assert(href);
  const { pathname, origin } = new URL(href);
  origins.add(origin);
  const path = pathname.slice(0, -3);
  const body = await get(pathname);
  const position = full.indexOf(body, offset);
  assert(position >= 0, `Missing or out of order in /llms-full.txt: ${path}`);
  offset = position + body.length;
  assert.doesNotMatch(
    body,
    /<\/?(?:Cards?|AuthorQuote|Founders|ErrorCodeTable)\b|^#+ .*\[step\]/m,
    path,
  );
  pages.set(path, await get(path, "text/html"));
  markdown.set(pathname, body);
}
assert(pages.has("/docs"), "Missing overview in /llms.txt");

for (const file of [
  "README.md",
  "packages/server/README.md",
  "packages/rate-limit/README.md",
  "packages/usage/README.md",
]) {
  markdown.set(file, await readFile(file, "utf8"));
}

let count = 0;
for (const [source, body] of markdown) {
  for (const [, href] of body.matchAll(
    /\]\(((?:https?:\/\/|\/|#)[^\s)]+)\)/g,
  )) {
    assert(href);
    const url = new URL(href, new URL(source, site));
    if (!/^\/docs(?:\/|\.md$|$)/.test(url.pathname)) continue;
    if (!origins.has(url.origin)) continue;
    const message = `${source} links to ${href}`;
    if (source.startsWith("/")) assert(url.pathname.endsWith(".md"), message);
    const html = pages.get(url.pathname.replace(/\.md$/, ""));
    assert(html, message);
    if (url.hash)
      assert(
        html.includes(`id="${decodeURIComponent(url.hash.slice(1))}"`),
        message,
      );
    count++;
  }
}
console.log(`Checked ${pages.size} pages and ${count} documentation links.`);
