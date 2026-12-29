import "./global.css";
import { Body } from "@/app/layout.client";
import { RootProvider } from "fumadocs-ui/provider/next";
import localFont from "next/font/local";
import type { Metadata, Viewport } from "next";
import { themeColors } from "@/lib/theme";
import { cn } from "cn";
import {
  appName,
  siteDescription,
  pageBrandKeywords,
  siteTitle,
} from "@/lib/shared";
import { siteJsonLd } from "@/lib/structured-data";
import { JsonLd } from "@/components/json-ld";
import { siteAuthor } from "@/lib/author";
import {
  getSiteUrl,
  isProductionDeploy,
  isPublicDocsDeploy,
} from "@/lib/site-url";
import { TooltipProvider } from "@/components/ui/tooltip";
import { MotionProvider } from "@/components/motion-provider";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";

const fontSans = localFont({
  src: "../assets/og/geist-latin.woff2",
  weight: "100 900",
  variable: "--font-geist",
});

const fontMono = localFont({
  src: "../assets/og/geist-mono-latin.woff2",
  weight: "100 900",
  variable: "--font-geist-mono",
});

const siteUrl = getSiteUrl();
const indexable = isPublicDocsDeploy();

export const ensureStatic = "navigation";

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: themeColors.light },
    { media: "(prefers-color-scheme: dark)", color: themeColors.dark },
  ],
};

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: {
    default: siteTitle,
    template: `%s | ${appName}`,
  },
  description: siteDescription,
  applicationName: appName,
  category: "technology",
  keywords: pageBrandKeywords,
  authors: [{ name: siteAuthor.name, url: siteAuthor.url }],
  creator: "@dimahkzx",
  publisher: appName,
  openGraph: {
    type: "website",
    locale: "en_US",
    url: siteUrl.origin,
    siteName: appName,
    title: siteTitle,
    description: siteDescription,
  },
  twitter: {
    card: "summary_large_image",
    site: "@dimahkzx",
    creator: "@dimahkzx",
    title: siteTitle,
    description: siteDescription,
  },
  robots: indexable
    ? { index: true, follow: true }
    : { index: false, follow: false },
};

export default function Layout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={cn(
        fontSans.className,
        "font-sans",
        fontSans.variable,
        fontMono.variable,
      )}
      suppressHydrationWarning
    >
      <head>
        <JsonLd data={siteJsonLd(siteUrl.origin)} />
      </head>
      <Body>
        <RootProvider theme={{ enabled: true }}>
          <MotionProvider>
            <TooltipProvider>{children}</TooltipProvider>
          </MotionProvider>
        </RootProvider>
        {isProductionDeploy() && (
          <>
            <Analytics />
            <SpeedInsights />
          </>
        )}
      </Body>
    </html>
  );
}
