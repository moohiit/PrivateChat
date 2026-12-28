import type { Metadata } from "next";

/**
 * Public facts about the site, used for metadata (title, description, link
 * previews). Server-side only: it reads non-public environment variables.
 */

export const SITE_NAME = "PrivateChat";

export const SITE_TITLE = "PrivateChat: end-to-end encrypted chat";

export const SITE_DESCRIPTION =
  "One-to-one chat where messages, photos, voice notes and files are encrypted in your browser before they are sent. See how it works in a live demo, no account needed.";

/**
 * Absolute address of the site, needed to turn `/og.png` into a full URL.
 * Order: an explicit NEXT_PUBLIC_SITE_URL, then the production domain Vercel
 * reports for the project (follows a custom domain automatically), then the
 * current live address.
 */
function siteUrl(): URL {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL;
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const candidates = [
    explicit,
    vercel ? `https://${vercel}` : undefined,
    "https://private-chat-taupe.vercel.app",
  ];
  for (const c of candidates) {
    if (!c) continue;
    try {
      return new URL(c);
    } catch {
      /* try the next one */
    }
  }
  return new URL("https://private-chat-taupe.vercel.app");
}

export const SITE_URL = siteUrl();

/** Static 1200x630 share image in public/ (not generated at request time). */
export const SHARE_IMAGE = {
  url: "/og.png",
  width: 1200,
  height: 630,
  alt: "PrivateChat: messages are encrypted in the browser; the server relays text it cannot read.",
};

/** Open Graph + Twitter tags for a page. Pages pass their own title/path. */
export function shareMetadata(opts: {
  title: string;
  description: string;
  path: string;
}): Pick<Metadata, "openGraph" | "twitter"> {
  return {
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      title: opts.title,
      description: opts.description,
      url: opts.path,
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: opts.title,
      description: opts.description,
      images: [SHARE_IMAGE],
    },
  };
}
