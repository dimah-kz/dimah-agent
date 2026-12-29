import { OgCard } from "@/components/og/og-card";
import { ServerArt } from "@/components/home/server-art";
import { heroTitle, packageVersion, siteSlogan } from "@/lib/shared";

export function HeroCard({
  eyebrow,
  path,
  version = true,
}: {
  eyebrow?: string;
  path?: string;
  version?: boolean;
}) {
  return (
    <OgCard
      art={
        <div style={{ display: "flex", width: 470, height: 366 }}>
          <ServerArt />
        </div>
      }
      badge={
        version && packageVersion !== "0.0.0" ? `v${packageVersion}` : undefined
      }
      eyebrow={eyebrow}
      path={path}
      title={heroTitle.lead}
      titleTail={`${heroTitle.sdk} ${heroTitle.subject}.`}
      description={siteSlogan}
    />
  );
}
