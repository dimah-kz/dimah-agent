import { arya, dimah } from "./author";
import type { BlogAuthor } from "./blog";

/**
 * Blog authors, by the key a post lists in its `authors` frontmatter.
 */
export const blogAuthors: Record<string, BlogAuthor> = {
  dimah: { ...dimah, name: "dimah", url: dimah.github },
  arya,
};
