import { createClient } from "@/lib/supabase/server";
import { chunk, selectAllPages } from "@/lib/supabase/paginate";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

export interface ProgressRow {
  user_id: string;
  video_id: string;
  is_completed: boolean;
  completed_at: string | null;
  total_watch_time: string | null;
  last_position: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Every user_video_progress row for the given users × videos, complete. Both id lists are chunked
 * (URL length) and every chunk pair is paged past PostgREST's silent 1000-row cap — a class of 10
 * students and 154 lessons already exceeds it in one unpaged read. Filtering by user server-side is
 * also the roster attribution: the class-educator RLS branch exposes EVERY viewer of a placed video,
 * including students of the educator's other classes that share it, and those must never count here.
 * Throws on a read error (see selectAllPages).
 */
export async function fetchProgressRows(
  supabase: SupabaseServerClient,
  userIds: string[],
  videoIds: string[],
): Promise<ProgressRow[]> {
  if (userIds.length === 0 || videoIds.length === 0) return [];
  const userChunks = chunk([...new Set(userIds)]);
  const videoChunks = chunk([...new Set(videoIds)]);

  const batches = await Promise.all(
    userChunks.flatMap((users) =>
      videoChunks.map((videos) =>
        selectAllPages<ProgressRow>((from, to) =>
          supabase
            .from("user_video_progress")
            .select("user_id, video_id, is_completed, completed_at, total_watch_time, last_position, created_at, updated_at")
            .in("user_id", users)
            .in("video_id", videos)
            .order("user_id", { ascending: true })
            .order("video_id", { ascending: true })
            .range(from, to),
        ),
      ),
    ),
  );
  return batches.flat();
}
