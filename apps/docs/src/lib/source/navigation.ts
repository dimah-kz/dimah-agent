export function sectionName(path: string): string {
  if (path.startsWith("usage/")) return "Usage";
  if (["index.mdx", "quickstart.mdx", "turn.mdx"].includes(path))
    return "Getting started";
  return "Server";
}
