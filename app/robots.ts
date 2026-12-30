import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/config/site";
import { LINK_PREVIEW_ROBOTS_AGENTS } from "@/lib/seo/link-preview-bots";

export const dynamic = "force-dynamic";

const PRIVATE_PATHS = [
  "/api/",
  "/auth/",
  "/onboarding/",
  "/maintenance",
  "/dashboard",
  "/admin",
  "/settings",
  "/approvals",
  "/reports",
  "/pending",
  "/question-bank",
  "/library",
  "/profile",
  "/reviews",
  "/classes",
  "/class/",
  "/lesson/",
];

/* Links people paste into a chat: closed to crawlers, open to the fetchers that draw the preview. */
const SHARED_LINK_PATHS = ["/welcome/", "/invite/"];

/**
 * Allow the public marketing surfaces (home, the educators directory + public profiles, legal
 * pages) and keep crawlers out of the auth-gated app and utility routes. A crawler that matches a
 * named group ignores the `*` group, so the preview group repeats every private path.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: [...PRIVATE_PATHS, ...SHARED_LINK_PATHS] },
      { userAgent: LINK_PREVIEW_ROBOTS_AGENTS, allow: ["/", ...SHARED_LINK_PATHS], disallow: PRIVATE_PATHS },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
