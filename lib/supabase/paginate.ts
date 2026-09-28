import "server-only";

/**
 * PostgREST caps every response at `max_rows` (1000 — supabase/config.toml and the hosted default)
 * and truncates SILENTLY: no error, just a short result. Any read whose row count scales with
 * students × lessons must page past that cap or its totals quietly undercount.
 */
export const PAGE_SIZE = 1000;

/** Largest id list sent in one `.in()` filter — 100 uuids ≈ 3.7 KB, well under gateway URL limits. */
export const IN_CHUNK_SIZE = 100;

export function chunk<T>(items: T[], size: number = IN_CHUNK_SIZE): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

type PageResult = PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;

/**
 * Reads EVERY row of a query by walking `.range()` pages until a short page comes back. `page` must
 * build a fresh query ordered by a UNIQUE key — without a total order Postgres may return rows in a
 * different order per page, so pages overlap or skip. Throws on a query error rather than returning a
 * partial result that would render as a misleadingly low count.
 */
export async function selectAllPages<T>(page: (from: number, to: number) => PageResult): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) return rows;
  }
}
