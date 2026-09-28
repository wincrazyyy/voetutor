import { createClient } from "@/lib/supabase/server";
import { chunk } from "@/lib/supabase/paginate";

/** Ids per RPC call — keeps each result set under PostgREST's 1000-row cap. */
const EMAIL_BATCH = 500;

/**
 * Sign-in email per account id, via the admin-only admin_get_user_emails SECURITY DEFINER RPC (the
 * app cannot read auth.users; the RPC RAISEs for non-admins, so the database is the boundary). Degrades
 * to an empty map on error — e.g. before its migration is applied — so the admin pages still render and
 * simply show the email as unavailable.
 */
export async function getAccountEmails(userIds: string[]): Promise<Map<string, string>> {
  const emails = new Map<string, string>();
  if (userIds.length === 0) return emails;
  const supabase = await createClient();
  const results = await Promise.all(
    chunk([...new Set(userIds)], EMAIL_BATCH).map((ids) =>
      supabase.rpc("admin_get_user_emails", { p_user_ids: ids }),
    ),
  );
  for (const { data, error } of results) {
    if (error) continue;
    for (const row of (data ?? []) as Array<{ user_id: string; email: string | null }>) {
      if (row.email) emails.set(row.user_id, row.email);
    }
  }
  return emails;
}
