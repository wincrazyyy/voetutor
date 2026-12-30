import type { Metadata } from "next";

import { SITE_NAME } from "@/lib/config/site";

interface ShareCard {
  title: string;
  description: string;
  /** Site-relative path that `og:url` names. */
  path: string;
  /** Defaults to the brand card. */
  image?: string;
}

const BRAND_CARD = { url: "/opengraph-image.png", width: 1200, height: 630, alt: SITE_NAME };

/**
 * A complete Open Graph + Twitter block. Next replaces a parent's `openGraph` / `twitter` whole instead of
 * merging field by field, so a page that sets only a title would lose the site name, type and image.
 */
export function shareMetadata({ title, description, path, image }: ShareCard): Pick<Metadata, "openGraph" | "twitter"> {
  const images = [image ?? BRAND_CARD];
  return {
    openGraph: { type: "website", siteName: SITE_NAME, locale: "en_US", title, description, url: path, images },
    twitter: { card: "summary_large_image", title, description, images },
  };
}

/**
 * Canonical link + share card for a PUBLIC, indexable page. The root layout declares no canonical on
 * purpose (every page would inherit it), so each public page calls this with its own path.
 */
export function publicPageMetadata(card: ShareCard): Metadata {
  return {
    description: card.description,
    alternates: { canonical: card.path },
    ...shareMetadata(card),
  };
}
