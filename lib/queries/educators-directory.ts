import { createClient } from "@/lib/supabase/server";
import type { PublicEducatorCard } from "@/lib/types/database";

/** Hard clamp inside list_published_educators (SQL): it never returns more rows, whatever limit is asked for. */
const RPC_MAX_ROWS = 60;

export interface ListEducatorsOptions {
  limit?: number;
  subject?: string | null;
}

/**
 * Bulk list of PUBLIC educator profiles (published + approved educators, plus admins) for the
 * marketplace surfaces — the homepage featured rack and the /educators directory. Reads through the
 * public.list_published_educators SECURITY DEFINER RPC, so it works for anonymous visitors and never
 * touches educator_profiles RLS directly. Premium-first, then verified, then most-recently-published.
 */
export async function listPublishedEducators(opts: ListEducatorsOptions = {}): Promise<PublicEducatorCard[]> {
  const supabase = await createClient();
  const { data } = await supabase.rpc("list_published_educators", {
    p_limit: opts.limit ?? 24,
    p_subject: opts.subject ?? null,
  });
  return (data ?? []) as PublicEducatorCard[];
}

/**
 * Ids of the published educator profiles, for the sitemap. Throws on a read error, so the caller chooses
 * its fallback. The RPC has no offset, so a full result may be cut short: that is logged as an error,
 * never silent. Listing past the clamp needs a paged RPC.
 */
export async function listSitemapEducatorIds(): Promise<string[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("list_published_educators", {
    p_limit: RPC_MAX_ROWS,
    p_subject: null,
  });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as PublicEducatorCard[];
  if (rows.length >= RPC_MAX_ROWS) {
    console.error(`[sitemap] list_published_educators returned its ${RPC_MAX_ROWS}-row maximum; some profiles may be missing.`);
  }
  return rows.map((row) => row.educator_id);
}
