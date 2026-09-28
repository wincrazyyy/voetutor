import { createClient } from "@/lib/supabase/server";
import { placedVideoRowsForClass } from "@/lib/curriculum/placements";
import {
  EMPTY_COMPLETION_SUMMARY,
  getClassCompletion,
  type ClassCompletionSummary,
  type LessonCompletionCount,
} from "@/lib/queries/class-engagement";
import type { TopicWithChildren } from "@/lib/queries/curriculum";
import type { Class } from "@/lib/types/database";

export interface EducatorClassSummary extends Class {
  student_count: number;
  topic_count: number;
  video_count: number;
  unanswered_post_count: number;
}

export async function getClassesForEducator(educatorId: string): Promise<EducatorClassSummary[]> {
  const supabase = await createClient();
  const { data: classes } = await supabase
    .from("classes")
    .select(
      "id, code, title, description, educator_id, price_cents, currency, is_published, published_at, created_at, updated_at",
    )
    .eq("educator_id", educatorId)
    .order("created_at", { ascending: false });

  if (!classes) return [];

  return Promise.all(
    classes.map(async (cls) => {
      const c = cls as Class;
      const [students, topics, videoRows, posts] = await Promise.all([
        supabase.from("class_enrollments").select("user_id", { count: "exact", head: true }).eq("class_id", c.id),
        supabase.from("topics").select("id", { count: "exact", head: true }).eq("class_id", c.id),
        placedVideoRowsForClass(supabase, c.id),
        supabase
          .from("forum_posts")
          .select("id", { count: "exact", head: true })
          .eq("class_id", c.id)
          .eq("is_resolved", false),
      ]);
      return {
        ...c,
        student_count: students.count ?? 0,
        topic_count: topics.count ?? 0,
        video_count: new Set(videoRows.map((v) => v.id)).size,
        unanswered_post_count: posts.count ?? 0,
      };
    }),
  );
}

export interface EducatorClassStats extends ClassCompletionSummary {
  unanswered_posts: number;
  /** Per-lesson completed / eligible for the curriculum board chips; null when the engagement read failed. */
  lesson_counts: Record<string, LessonCompletionCount> | null;
}

/** Unresolved forum threads in a class — the "Open Q&A" count. */
export async function countUnansweredPosts(classId: string): Promise<number> {
  const supabase = await createClient();
  const { count } = await supabase
    .from("forum_posts")
    .select("id", { count: "exact", head: true })
    .eq("class_id", classId)
    .eq("is_resolved", false);
  return count ?? 0;
}

/**
 * The class-wide stat cells shared by the class page, the admin HUD and the student insight page:
 * Access-Pass-aware completion (each student measured against the lessons they can open — see
 * getClassCompletion), roster watch time, open Q&A, and the board's per-lesson counts. A failed
 * engagement read degrades to zeros (and hidden board chips) rather than taking down the pages that
 * embed these numbers.
 */
export async function getEducatorClassStats(
  classId: string,
  options: { curriculum?: TopicWithChildren[] | Promise<TopicWithChildren[]> } = {},
): Promise<EducatorClassStats> {
  const [completion, unansweredPosts] = await Promise.all([
    getClassCompletion(classId, options).catch(() => null),
    countUnansweredPosts(classId),
  ]);
  return {
    ...(completion?.summary ?? EMPTY_COMPLETION_SUMMARY),
    unanswered_posts: unansweredPosts,
    lesson_counts: completion?.lesson_counts ?? null,
  };
}
