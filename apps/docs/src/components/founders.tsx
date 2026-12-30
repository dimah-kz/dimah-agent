import { AuthorAvatars } from "@/components/author-avatars";
import { arya, dimah, founders } from "@/lib/author";

// The names link to personal sites, the portraits to GitHub.
const profiles = founders.map((founder) => ({
  ...founder,
  url: founder.github,
}));

export function Founders() {
  return (
    <div className="not-prose flex items-center gap-3 text-left">
      <AuthorAvatars authors={profiles} size="lg" />
      <div className="text-sm leading-5 text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a:hover]:text-(--signal-ink)">
        <div className="text-xs">Founded by</div>
        <a href={dimah.url}>{dimah.name}</a> &amp;{" "}
        <a href={arya.url}>{arya.name}</a>
      </div>
    </div>
  );
}
