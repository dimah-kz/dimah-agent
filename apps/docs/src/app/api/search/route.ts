import { createFromSource } from "fumadocs-core/search/server";
import { catalogEntries, WHEN } from "@/lib/error-code-catalog";
import { source } from "@/lib/source";

export const { GET } = createFromSource(source, {
  language: "english",
  async buildIndex(page) {
    const data = await page.data.structuredData();
    const contents = [...data.contents];

    // The error tables are rendered from package exports, outside the MDX index.
    if (page.url === "/docs/errors") {
      for (const group of ["server", "usage"] as const) {
        for (const { code, status } of catalogEntries(group)) {
          contents.push({
            heading: group === "server" ? "server" : "usage-plugin",
            content: `${code} (${status}) ${WHEN[code]}`,
          });
        }
      }
    }

    return {
      id: page.url,
      url: page.url,
      title: page.data.metaTitle ?? page.data.title,
      description: page.data.description,
      structuredData: { ...data, contents },
    };
  },
});
