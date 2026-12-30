import { arya, dimah, founders } from "./author";
import type { BlogAuthor } from "./blog";
import {
  appName,
  blogRoute,
  docsRoute,
  githubRepoUrl,
  npmPackageUrls,
  packageVersion,
  siteDescription,
  siteKeywords,
  siteSlogan,
} from "./shared";

/*
 * JSON-LD (https://schema.org) for search engines. The root layout adds the
 * site graph to every page; docs pages and blog posts add their own, which
 * point at the site's nodes by `@id`.
 */

/** `JSON.stringify` for a `<script>`: escapes `<` so data cannot close it. */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replaceAll("<", "\\u003c");
}

/** A step of a breadcrumb trail: its name and its path (`/docs/server`). */
export interface Crumb {
  name: string;
  url: string;
}

const organizationId = (origin: string) => `${origin}/#organization`;
const websiteId = (origin: string) => `${origin}/#website`;
const softwareId = (origin: string) => `${origin}/#software`;
const blogId = (origin: string) => `${origin}${blogRoute}#blog`;

/**
 * The publisher, with its logo: Google needs one for the Organization and
 * the publisher of an article. The 192px app icon (`app/icon1.tsx`).
 */
function organization(origin: string) {
  return {
    "@type": "Organization",
    "@id": organizationId(origin),
    name: appName,
    url: origin,
    logo: {
      "@type": "ImageObject",
      url: `${origin}/icon1`,
      width: 192,
      height: 192,
    },
  };
}

function person(author: BlogAuthor) {
  return {
    "@type": "Person",
    name: author.name,
    url: author.url,
    sameAs: author.x ? [`https://x.com/${author.x}`] : undefined,
  };
}

/** A page with only a breadcrumb trail, like a blog tag page. */
export function breadcrumbJsonLd(origin: string, crumbs: Crumb[]) {
  return {
    "@context": "https://schema.org",
    ...breadcrumbList(origin, crumbs),
  };
}

/** Home › … › the page, as a `BreadcrumbList`. */
function breadcrumbList(origin: string, crumbs: Crumb[]) {
  const trail: Crumb[] = [{ name: appName, url: "/" }, ...crumbs];
  const last = trail.at(-1)?.url ?? "/";

  return {
    "@type": "BreadcrumbList",
    "@id": `${absolute(origin, last)}#breadcrumb`,
    itemListElement: trail.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: absolute(origin, crumb.url),
    })),
  };
}

/** A docs page: a `TechArticle` and its breadcrumb trail. */
export function docsPageJsonLd(input: {
  origin: string;
  url: string;
  title: string;
  description?: string;
  keywords?: string[];
  image: string;
  /** The sidebar tab, like "Server". */
  section: string;
  dateModified?: Date;
  crumbs: Crumb[];
}) {
  const { origin } = input;
  const pageUrl = absolute(origin, input.url);

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "TechArticle",
        "@id": `${pageUrl}#article`,
        headline: input.title,
        description: input.description,
        keywords: input.keywords,
        about: { "@id": softwareId(origin) },
        url: pageUrl,
        mainEntityOfPage: {
          "@type": "WebPage",
          "@id": pageUrl,
          breadcrumb: { "@id": `${pageUrl}#breadcrumb` },
        },
        image: absolute(origin, input.image),
        inLanguage: "en",
        articleSection: input.section,
        dateModified: input.dateModified?.toISOString(),
        isPartOf: { "@id": websiteId(origin) },
        author: { "@id": organizationId(origin) },
        publisher: { "@id": organizationId(origin) },
      },
      breadcrumbList(origin, input.crumbs),
    ],
  };
}

/** A blog post: a `BlogPosting` and its breadcrumb trail. */
export function blogPostJsonLd(input: {
  origin: string;
  url: string;
  title: string;
  description?: string;
  image: string;
  datePublished?: Date;
  dateModified?: Date;
  authors: BlogAuthor[];
  tags: string[];
}) {
  const { origin } = input;
  const pageUrl = absolute(origin, input.url);
  const published = input.datePublished?.toISOString();

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BlogPosting",
        "@id": `${pageUrl}#article`,
        headline: input.title,
        description: input.description,
        url: pageUrl,
        mainEntityOfPage: {
          "@type": "WebPage",
          "@id": pageUrl,
          breadcrumb: { "@id": `${pageUrl}#breadcrumb` },
        },
        image: absolute(origin, input.image),
        inLanguage: "en",
        datePublished: published,
        dateModified: input.dateModified?.toISOString() ?? published,
        author: input.authors.map(person),
        publisher: { "@id": organizationId(origin) },
        keywords: input.tags.length > 0 ? input.tags.join(", ") : undefined,
        isPartOf: { "@id": blogId(origin) },
      },
      breadcrumbList(origin, [
        { name: "Blog", url: blogRoute },
        { name: input.title, url: input.url },
      ]),
    ],
  };
}

/** The blog's index: a `Blog` that lists its posts. */
export function blogJsonLd(input: {
  origin: string;
  title: string;
  description: string;
  posts: { url: string; title: string; description?: string; date?: Date }[];
}) {
  const { origin } = input;

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Blog",
        "@id": blogId(origin),
        name: input.title,
        description: input.description,
        url: absolute(origin, blogRoute),
        inLanguage: "en",
        publisher: organization(origin),
        isPartOf: { "@id": websiteId(origin) },
        blogPost: input.posts.map((post) => ({
          "@type": "BlogPosting",
          "@id": `${absolute(origin, post.url)}#article`,
          headline: post.title,
          description: post.description,
          url: absolute(origin, post.url),
          datePublished: post.date?.toISOString(),
        })),
      },
      breadcrumbList(origin, [{ name: "Blog", url: blogRoute }]),
    ],
  };
}

/** The site: who publishes it, the site itself, and the software it documents. */
export function siteJsonLd(origin: string) {
  const repo = githubRepoUrl();
  const software = { "@id": softwareId(origin) };
  const credits = {
    author: { "@id": dimah.url },
    contributor: { "@id": arya.url },
  };
  const publisher = { "@id": organizationId(origin) };

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        ...organization(origin),
        founder: founders.map(({ name, url, image, github, x }) => ({
          "@type": "Person",
          "@id": url,
          name,
          url,
          image: absolute(origin, image),
          sameAs: [github, `https://x.com/${x}`],
        })),
        slogan: siteSlogan,
        sameAs: [repo],
      },
      {
        "@type": "WebSite",
        "@id": websiteId(origin),
        name: appName,
        url: origin,
        description: siteDescription,
        inLanguage: "en",
        about: software,
        keywords: siteKeywords.join(", "),
        publisher,
      },
      {
        "@type": "SoftwareApplication",
        ...software,
        name: appName,
        description: siteDescription,
        url: origin,
        applicationCategory: "DeveloperApplication",
        applicationSubCategory: "AI agent backend",
        operatingSystem: "Cross-platform",
        softwareRequirements: "Node.js 24 or later and the Vercel AI SDK",
        softwareHelp: {
          "@id": `${origin}${docsRoute}`,
          "@type": "WebPage",
          url: `${origin}${docsRoute}`,
        },
        softwareVersion: packageVersion,
        license: "https://opensource.org/licenses/MIT",
        isAccessibleForFree: true,
        downloadUrl: npmPackageUrls[0],
        sameAs: npmPackageUrls,
        keywords: siteKeywords.join(", "),
        ...credits,
        publisher,
        offers: {
          "@type": "Offer",
          price: "0",
          priceCurrency: "USD",
        },
        featureList: [
          "Named agents for streaming chat and background jobs",
          "Per-user tool permissions enforced at every model step",
          "MCP connections with the caller’s credentials",
          "Optional credit reservations and settlement from token usage",
          "PostgreSQL and SQLite support through Drizzle, Prisma and Kysely",
        ],
      },
      {
        "@type": "SoftwareSourceCode",
        "@id": `${origin}/#source`,
        targetProduct: software,
        name: appName,
        description: siteDescription,
        url: origin,
        codeRepository: repo,
        programmingLanguage: "TypeScript",
        runtimePlatform: "Node.js 24+",
        license: "https://opensource.org/licenses/MIT",
        isAccessibleForFree: true,
        ...credits,
        publisher,
      },
    ],
  };
}

/** `/docs/x` on the site's origin; `/` is the bare origin, like canonicals. */
function absolute(origin: string, path: string) {
  return path === "/" ? origin : `${origin}${path}`;
}
