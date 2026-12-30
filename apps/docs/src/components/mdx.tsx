import defaultMdxComponents from "fumadocs-ui/mdx";
import * as AccordionComponents from "fumadocs-ui/components/accordion";
import * as TabsComponents from "fumadocs-ui/components/tabs";
import * as FilesComponents from "fumadocs-ui/components/files";
import * as CardComponents from "fumadocs-ui/components/card";
import * as StepsComponents from "fumadocs-ui/components/steps";
import type { MDXComponents } from "mdx/types";
import { AuthorQuote } from "@/components/author-quote";
import { ErrorCodeTable } from "@/components/error-code-table";
import { Founders } from "@/components/founders";

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    AuthorQuote,
    ErrorCodeTable,
    Founders,
    ...AccordionComponents,
    ...TabsComponents,
    ...FilesComponents,
    ...CardComponents,
    ...StepsComponents,
    ...components,
  } satisfies MDXComponents;
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = ReturnType<typeof getMDXComponents>;
}
