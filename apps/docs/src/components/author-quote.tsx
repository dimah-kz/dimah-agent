import { ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";
import { siteAuthor } from "@/lib/author";
import { QuoteKey } from "./home/quote-key";
import styles from "./author-quote.module.css";

export function AuthorQuote({
  children,
  excerpt = false,
}: {
  children: ReactNode;
  excerpt?: boolean;
}) {
  return (
    <figure className={`not-prose ${excerpt ? styles.excerpt : styles.note}`}>
      {excerpt && <QuoteKey />}
      <blockquote>{children}</blockquote>
      <figcaption className={styles.signature}>
        <a href={siteAuthor.url} className={styles.author}>
          <Image
            src={siteAuthor.image}
            alt=""
            width={40}
            height={40}
            className="rounded-full"
          />
          <span>
            <span className={styles.name}>{siteAuthor.name}</span>
            {siteAuthor.title}
          </span>
        </a>
        {excerpt && (
          <Link href="/docs#why-i-built-dimah-agent" className={styles.story}>
            Why I built dimah-agent <ArrowRight size={15} aria-hidden />
          </Link>
        )}
      </figcaption>
    </figure>
  );
}
