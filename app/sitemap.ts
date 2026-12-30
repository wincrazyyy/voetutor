import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/config/site";
import { listSitemapEducatorIds } from "@/lib/queries/educators-directory";

export const dynamic = "force-dynamic";

/** Degrades on purpose: a failed read still serves the static pages, never an error page to a crawler. */
async function educatorEntries(): Promise<MetadataRoute.Sitemap> {
  try {
    const ids = await listSitemapEducatorIds();
    return ids.map((id) => ({ url: `${SITE_URL}/educators/${id}`, changeFrequency: "weekly", priority: 0.7 }));
  } catch (error) {
    console.error("[sitemap] educator profiles left out:", error);
    return [];
  }
}

/**
 * The public, crawlable surfaces: the static pages plus every published educator profile. No
 * `lastModified`: we hold no real last-edited date for these pages, and a made-up one is worse than none.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return [
    { url: `${SITE_URL}/`, changeFrequency: "daily", priority: 1 },
    { url: `${SITE_URL}/educators`, changeFrequency: "daily", priority: 0.9 },
    { url: `${SITE_URL}/privacy`, changeFrequency: "monthly", priority: 0.3 },
    { url: `${SITE_URL}/terms`, changeFrequency: "monthly", priority: 0.3 },
    ...(await educatorEntries()),
  ];
}
