import type { Route } from "next";
import Link from "next/link";

const URL_PATTERN = /(https?:\/\/[^\s]+)/g;

/**
 * Plain message text with our own links made tappable (the in-app copy of an
 * SMS or e-mail). Only URLs on `origin` become links, opened in the app;
 * anything else stays text.
 */
export function LinkedText({ text, origin, className }: { text: string; origin: string; className?: string }) {
  const parts = text.split(URL_PATTERN);
  return (
    <p className={className}>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        // Trailing punctuation belongs to the sentence, not the link.
        const [, url, tail] = /^(.*?)([.,;:!?)]*)$/.exec(part)!;
        let path: string | null = null;
        try {
          const u = new URL(url);
          if (u.origin === origin) path = `${u.pathname}${u.search}`;
        } catch {
          path = null;
        }
        return path ? (
          <span key={i}>
            <Link href={path as Route} className="break-all underline underline-offset-4 hover:text-red2">
              {url}
            </Link>
            {tail}
          </span>
        ) : (
          part
        );
      })}
    </p>
  );
}
