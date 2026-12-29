import {
  getPageBreadcrumbs,
  getPageImage,
  getPageMarkdownUrl,
  source,
} from "@/lib/source";
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
  MarkdownCopyButton,
  ViewOptionsPopover,
} from "fumadocs-ui/layouts/notebook/page";
import { notFound } from "next/navigation";
import { getMDXComponents } from "@/components/mdx";
import type { Metadata } from "next";
import { createRelativeLink } from "fumadocs-ui/mdx";
import {
  appName,
  pageBrandKeywords,
  githubContentUrl,
  shareImage,
} from "@/lib/shared";
import { docsPageJsonLd } from "@/lib/structured-data";
import { getSiteUrl } from "@/lib/site-url";
import { JsonLd } from "@/components/json-ld";
import { PageUpdated } from "@/components/page-updated";
import { sectionName } from "@/lib/source/navigation";

export default async function Page(props: PageProps<"/docs/[[...slug]]">) {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const { body: MDX, toc } = await page.data.load();
  const markdownUrl = getPageMarkdownUrl(page).url;
  const contentFile = `docs/${page.path}`;

  return (
    <>
      <JsonLd
        data={docsPageJsonLd({
          origin: getSiteUrl().origin,
          url: page.url,
          title: page.data.metaTitle ?? page.data.title,
          keywords: page.data.keywords,
          description: page.data.description,
          image: getPageImage(page).url,
          section: sectionName(page.path),
          dateModified: page.data.lastModified,
          crumbs: getPageBreadcrumbs(page),
        })}
      />
      <DocsPage
        toc={toc}
        tableOfContent={{ single: true }}
        full={page.data.full}
        breadcrumb={{ enabled: false }}
        footer={{ className: "docs-pager" }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="section-name">{sectionName(page.path)}</span>
          <div className="flex items-center gap-1">
            <MarkdownCopyButton
              markdownUrl={markdownUrl}
              className="copy-doc"
            />
            <ViewOptionsPopover
              markdownUrl={markdownUrl}
              githubUrl={githubContentUrl(contentFile, "view")}
            />
          </div>
        </div>
        <DocsTitle className="text-4xl font-semibold tracking-[-0.045em] sm:text-[2.625rem]">
          {page.data.title}
        </DocsTitle>
        <DocsDescription className="mb-2 leading-relaxed text-pretty">
          {page.data.description}
        </DocsDescription>
        <DocsBody>
          <MDX
            components={getMDXComponents({
              a: createRelativeLink(source, page),
            })}
          />
        </DocsBody>
        <PageUpdated
          date={page.data.lastModified}
          editUrl={githubContentUrl(contentFile, "edit")}
          className="mt-4"
        />
      </DocsPage>
    </>
  );
}

export async function generateStaticParams() {
  return source.generateParams();
}

export async function generateMetadata(
  props: PageProps<"/docs/[[...slug]]">,
): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug);
  if (!page) notFound();

  const markdownUrl = getPageMarkdownUrl(page).url;
  const title = page.data.metaTitle ?? page.data.title;
  const image = shareImage(getPageImage(page).url, title);

  return {
    title,
    description: page.data.description,
    keywords: [...pageBrandKeywords, ...(page.data.keywords ?? [])],
    alternates: {
      canonical: page.url,
      types: {
        "text/markdown": markdownUrl,
      },
    },
    openGraph: {
      title,
      description: page.data.description,
      url: page.url,
      siteName: appName,
      images: image,
      locale: "en_US",
      type: "article",
      section: sectionName(page.path),
      modifiedTime: page.data.lastModified?.toISOString(),
    },
    twitter: {
      card: "summary_large_image",
      site: "@dimahkzx",
      creator: "@dimahkzx",
      title,
      description: page.data.description,
      images: image,
    },
  };
}
