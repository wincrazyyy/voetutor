import { createClient } from "@/lib/supabase/server";
import { chunk, selectAllPages } from "@/lib/supabase/paginate";
import { getCurriculumForClass, type TopicWithChildren } from "@/lib/queries/curriculum";
import { fetchProgressRows } from "@/lib/queries/progress-rows";
import {
  addPassItems,
  collectPlacementContexts,
  emptyGrants,
  isVideoAccessible,
  type PassGrants,
} from "@/lib/curriculum/access-scope";
import { getDisplayName, intervalToSeconds } from "@/lib/utils/format";
import type { StudentAccess } from "@/lib/queries/class-access";
import type { EnrollmentAccess, UserRole, VideoStatus } from "@/lib/types/database";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * One student's state on one lesson. `no_access` wins over any progress: a scoped student whose pass
 * no longer covers the lesson is outside its denominator, exactly as on the student insight page.
 */
export type LessonStatus = "completed" | "in_progress" | "not_started" | "no_access";

/** Completed after playing less than this share of the video — skipped ahead or used "Mark as Complete". */
const SKIPPED_AHEAD_RATIO = 0.5;

export interface EngagementLesson {
  video_id: string;
  title: string;
  duration_seconds: number;
  status: VideoStatus;
  topic_id: string;
  topic_title: string;
  /** The first placement's subtopic in reading order; null for a topic-level placement. */
  subtopic_title: string | null;
  /** 1-based position in the class's reading order. */
  position: number;
}

export interface LessonEngagementSummary extends EngagementLesson {
  /** Roster members who can open the lesson — the completion denominator. */
  eligible: number;
  completed: number;
  in_progress: number;
  not_started: number;
  no_access: number;
  completion_percent: number;
  /** Roster watch time on this lesson, in or out of scope — real activity is real. */
  watch_seconds: number;
  last_activity_at: string | null;
}

export interface LessonViewer {
  student_id: string;
  name: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  /** Only students have an insight page; any other enrolled role renders without a link. */
  is_student: boolean;
  access: StudentAccess;
  status: LessonStatus;
  watch_seconds: number;
  last_position_seconds: number;
  completed_at: string | null;
  last_watched_at: string | null;
  skipped_ahead: boolean;
}

export interface LessonRef {
  video_id: string;
  title: string;
}

export interface LessonViewersDetail {
  lesson: LessonEngagementSummary;
  /** Every node the lesson sits in within this class (a library video can be placed more than once). */
  placements: Array<{ topic_title: string; subtopic_title: string | null }>;
  viewers: LessonViewer[];
  previous: LessonRef | null;
  next: LessonRef | null;
  total_lessons: number;
}

export interface StudentLessonProgress {
  video_id: string;
  title: string;
  status: LessonStatus;
  watch_seconds: number;
  last_position_seconds: number;
}

export interface StudentRosterRow {
  user_id: string;
  name: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  is_student: boolean;
  access: StudentAccess;
  accessible_total: number;
  completed_count: number;
  total_watch_seconds: number;
  lessons: StudentLessonProgress[];
}

/**
 * Class-wide completion, Access-Pass aware: each student is measured only against the lessons they can
 * open. With everyone on full access this equals the plain students x lessons rate.
 */
export interface ClassCompletionSummary {
  total_students: number;
  /** Enrolments with the whole curriculum. */
  full_access_students: number;
  /** Enrolments limited to their Access Passes (trial / partial purchase). */
  pass_students: number;
  total_videos: number;
  /** Completions on lessons the student can open — one outside their pass doesn't count. */
  total_completions: number;
  /** Sum over students of the lessons they can open — the completion denominator. */
  accessible_total: number;
  /** total_completions / accessible_total, 0–100 (0 when nobody can open anything). */
  average_completion_rate: number;
  /** Roster watch time across the class's lessons, in or out of scope. */
  total_watch_seconds: number;
}

export const EMPTY_COMPLETION_SUMMARY: ClassCompletionSummary = {
  total_students: 0,
  full_access_students: 0,
  pass_students: 0,
  total_videos: 0,
  total_completions: 0,
  accessible_total: 0,
  average_completion_rate: 0,
  total_watch_seconds: 0,
};

export interface ClassEngagement {
  summary: ClassCompletionSummary;
  lessons: LessonEngagementSummary[];
  students: StudentRosterRow[];
}

export interface LessonCompletionCount {
  completed: number;
  eligible: number;
}

export interface ClassCompletion {
  summary: ClassCompletionSummary;
  /** Per-lesson completed / eligible — the curriculum board's "who watched" chips. */
  lesson_counts: Record<string, LessonCompletionCount>;
}

interface RosterMember {
  user_id: string;
  name: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  is_student: boolean;
  access: StudentAccess;
}

interface ProgressFacts {
  is_completed: boolean;
  completed_at: string | null;
  watch_seconds: number;
  last_position_seconds: number;
  last_watched_at: string;
}

interface EngagementSnapshot {
  lessons: EngagementLesson[];
  placementPaths: Map<string, Array<{ topic_title: string; subtopic_title: string | null }>>;
  roster: RosterMember[];
  canAccess: (userId: string, videoId: string) => boolean;
  progressOf: (userId: string, videoId: string) => ProgressFacts | undefined;
}

/** Distinct lessons in reading order (topic-level materials, then each subtopic), first occurrence wins. */
function flattenLessons(curriculum: TopicWithChildren[]): Pick<EngagementSnapshot, "lessons" | "placementPaths"> {
  const lessons: EngagementLesson[] = [];
  const placementPaths: EngagementSnapshot["placementPaths"] = new Map();
  const seen = new Set<string>();

  const visit = (
    topic: TopicWithChildren,
    subtopicTitle: string | null,
    video: TopicWithChildren["videos"][number],
  ) => {
    const path = { topic_title: topic.title, subtopic_title: subtopicTitle };
    const paths = placementPaths.get(video.id);
    if (paths) paths.push(path);
    else placementPaths.set(video.id, [path]);
    if (seen.has(video.id)) return;
    seen.add(video.id);
    lessons.push({
      video_id: video.id,
      title: video.title,
      duration_seconds: intervalToSeconds(video.duration),
      status: video.status,
      topic_id: topic.id,
      topic_title: topic.title,
      subtopic_title: subtopicTitle,
      position: lessons.length + 1,
    });
  };

  for (const topic of curriculum) {
    for (const video of topic.videos) visit(topic, null, video);
    for (const subtopic of topic.subtopics) {
      for (const video of subtopic.videos) visit(topic, subtopic.title, video);
    }
  }
  return { lessons, placementPaths };
}

interface RosterProfile {
  id: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  role: UserRole;
}

async function loadRosterProfiles(
  supabase: SupabaseServerClient,
  userIds: string[],
): Promise<Map<string, RosterProfile>> {
  const results = await Promise.all(
    chunk(userIds).map((ids) =>
      supabase
        .from("profiles_public")
        .select("id, first_name, last_name, display_name, avatar_url, role")
        .in("id", ids),
    ),
  );
  const map = new Map<string, RosterProfile>();
  for (const { data, error } of results) {
    if (error) throw new Error(error.message);
    for (const p of (data ?? []) as RosterProfile[]) map.set(p.id, p);
  }
  return map;
}

/**
 * Each scoped student's held passes: the union of what they grant (for access checks) and their names
 * (for the access chips). Holder rows of `full` students are ignored — they are inert while full (see
 * class_pass_holders). A scoped student with no holders gets no entry and so resolves fail-closed.
 */
async function loadScopedPasses(
  supabase: SupabaseServerClient,
  classId: string,
  scopedIds: Set<string>,
): Promise<{ grantsByUser: Map<string, PassGrants>; passesByUser: Map<string, StudentAccess["passes"]> }> {
  const grantsByUser = new Map<string, PassGrants>();
  const passesByUser = new Map<string, StudentAccess["passes"]>();
  if (scopedIds.size === 0) return { grantsByUser, passesByUser };

  const holders = (
    await selectAllPages<{ user_id: string; pass_id: string; class_passes: { name: string } | null }>((from, to) =>
      supabase
        .from("class_pass_holders")
        .select("user_id, pass_id, class_passes(name)")
        .eq("class_id", classId)
        .order("user_id", { ascending: true })
        .order("pass_id", { ascending: true })
        .range(from, to),
    )
  ).filter((h) => scopedIds.has(h.user_id));
  if (holders.length === 0) return { grantsByUser, passesByUser };

  const passIds = [...new Set(holders.map((h) => h.pass_id))];
  const itemBatches = await Promise.all(
    chunk(passIds).map((ids) =>
      selectAllPages<{ id: string; pass_id: string; topic_id: string | null; subtopic_id: string | null; video_id: string | null }>(
        (from, to) =>
          supabase
            .from("class_pass_items")
            .select("id, pass_id, topic_id, subtopic_id, video_id")
            .in("pass_id", ids)
            .order("id", { ascending: true })
            .range(from, to),
      ),
    ),
  );
  const itemsByPass = new Map<string, Array<{ topic_id: string | null; subtopic_id: string | null; video_id: string | null }>>();
  for (const item of itemBatches.flat()) {
    const list = itemsByPass.get(item.pass_id);
    if (list) list.push(item);
    else itemsByPass.set(item.pass_id, [item]);
  }

  for (const holder of holders) {
    let grants = grantsByUser.get(holder.user_id);
    if (!grants) {
      grants = emptyGrants();
      grantsByUser.set(holder.user_id, grants);
    }
    addPassItems(grants, itemsByPass.get(holder.pass_id) ?? []);
    const passes = passesByUser.get(holder.user_id) ?? [];
    passes.push({ id: holder.pass_id, name: holder.class_passes?.name ?? "Pass" });
    passesByUser.set(holder.user_id, passes);
  }
  return { grantsByUser, passesByUser };
}

/**
 * One consistent read of a class's roster × lessons: the curriculum (reading order + every placement
 * context), the roster with names and Access-Pass scope, and the roster's progress rows. Every
 * cross-user read rides existing RLS — class_enrollments / class_pass_* / user_video_progress each
 * have a class-educator branch and an is_admin() branch — and names come from profiles_public.
 * `curriculum` may be handed in (even as a still-pending promise, so the roster read overlaps it)
 * when the caller already fetches it — only its structure is used; `onlyVideoId` narrows the progress
 * read for the single-lesson page; `withProfiles: false` skips the name lookup for count-only callers.
 * Throws on a read error so a failure never renders as "nobody watched".
 */
async function loadEngagementSnapshot(
  classId: string,
  options: {
    curriculum?: TopicWithChildren[] | Promise<TopicWithChildren[]>;
    onlyVideoId?: string;
    withProfiles?: boolean;
  } = {},
): Promise<EngagementSnapshot> {
  const supabase = await createClient();

  const [curriculum, enrollments] = await Promise.all([
    options.curriculum ?? getCurriculumForClass(classId, null),
    selectAllPages<{ user_id: string; access_scope: EnrollmentAccess }>((from, to) =>
      supabase
        .from("class_enrollments")
        .select("user_id, access_scope")
        .eq("class_id", classId)
        .order("user_id", { ascending: true })
        .range(from, to),
    ),
  ]);

  const { lessons, placementPaths } = flattenLessons(curriculum);
  const contexts = collectPlacementContexts(curriculum);
  const rosterIds = enrollments.map((e) => e.user_id);
  const scopedIds = new Set(enrollments.filter((e) => e.access_scope === "scoped").map((e) => e.user_id));
  const progressVideoIds = options.onlyVideoId ? [options.onlyVideoId] : lessons.map((l) => l.video_id);

  const [profiles, { grantsByUser, passesByUser }, progressRows] = await Promise.all([
    options.withProfiles === false
      ? new Map<string, RosterProfile>()
      : loadRosterProfiles(supabase, rosterIds),
    loadScopedPasses(supabase, classId, scopedIds),
    fetchProgressRows(supabase, rosterIds, progressVideoIds),
  ]);

  const roster: RosterMember[] = enrollments.map((e) => {
    const p = profiles.get(e.user_id);
    return {
      user_id: e.user_id,
      name: p ? getDisplayName(p.first_name, p.last_name, p.display_name) : "Unknown student",
      first_name: p?.first_name ?? null,
      last_name: p?.last_name ?? null,
      display_name: p?.display_name ?? null,
      avatar_url: p?.avatar_url ?? null,
      is_student: p?.role === "student",
      access: {
        scope: e.access_scope,
        passes: e.access_scope === "scoped" ? (passesByUser.get(e.user_id) ?? []) : [],
      },
    };
  });
  roster.sort((a, b) => a.name.localeCompare(b.name));

  const progress = new Map<string, ProgressFacts>();
  for (const row of progressRows) {
    progress.set(`${row.user_id}:${row.video_id}`, {
      is_completed: row.is_completed,
      completed_at: row.completed_at,
      watch_seconds: intervalToSeconds(row.total_watch_time),
      last_position_seconds: intervalToSeconds(row.last_position),
      last_watched_at: row.updated_at,
    });
  }

  const scopeById = new Map(enrollments.map((e) => [e.user_id, e.access_scope]));
  return {
    lessons,
    placementPaths,
    roster,
    canAccess: (userId, videoId) =>
      isVideoAccessible(scopeById.get(userId) ?? "scoped", grantsByUser.get(userId), contexts.get(videoId), videoId),
    progressOf: (userId, videoId) => progress.get(`${userId}:${videoId}`),
  };
}

function statusOf(accessible: boolean, facts: ProgressFacts | undefined): LessonStatus {
  if (!accessible) return "no_access";
  if (facts?.is_completed) return "completed";
  return facts ? "in_progress" : "not_started";
}

function summarizeLesson(snapshot: EngagementSnapshot, lesson: EngagementLesson): LessonEngagementSummary {
  const counts = { completed: 0, in_progress: 0, not_started: 0, no_access: 0 };
  let watchSeconds = 0;
  let lastActivityAt: string | null = null;
  for (const member of snapshot.roster) {
    const facts = snapshot.progressOf(member.user_id, lesson.video_id);
    counts[statusOf(snapshot.canAccess(member.user_id, lesson.video_id), facts)] += 1;
    if (facts) {
      watchSeconds += facts.watch_seconds;
      if (!lastActivityAt || facts.last_watched_at > lastActivityAt) lastActivityAt = facts.last_watched_at;
    }
  }
  const eligible = snapshot.roster.length - counts.no_access;
  return {
    ...lesson,
    ...counts,
    eligible,
    completion_percent: eligible === 0 ? 0 : Math.round((counts.completed / eligible) * 100),
    watch_seconds: watchSeconds,
    last_activity_at: lastActivityAt,
  };
}

function summarizeClass(
  roster: RosterMember[],
  lessons: LessonEngagementSummary[],
): ClassCompletionSummary {
  const fullAccess = roster.filter((m) => m.access.scope === "full").length;
  const completions = lessons.reduce((acc, l) => acc + l.completed, 0);
  const accessible = lessons.reduce((acc, l) => acc + l.eligible, 0);
  return {
    total_students: roster.length,
    full_access_students: fullAccess,
    pass_students: roster.length - fullAccess,
    total_videos: lessons.length,
    total_completions: completions,
    accessible_total: accessible,
    average_completion_rate: accessible === 0 ? 0 : Math.round((completions / accessible) * 100),
    total_watch_seconds: lessons.reduce((acc, l) => acc + l.watch_seconds, 0),
  };
}

/**
 * Both lenses of the class statistics page from one snapshot: per-lesson engagement (who watched each
 * lesson) and per-student progress (what each student watched). Sharing the snapshot keeps the two
 * lenses in exact agreement — including Access-Pass scope, which the per-student lens now honours too.
 */
export async function getClassEngagement(classId: string): Promise<ClassEngagement> {
  const snapshot = await loadEngagementSnapshot(classId);

  const students: StudentRosterRow[] = snapshot.roster.map((member) => {
    const lessons: StudentLessonProgress[] = snapshot.lessons.map((lesson) => {
      const facts = snapshot.progressOf(member.user_id, lesson.video_id);
      return {
        video_id: lesson.video_id,
        title: lesson.title,
        status: statusOf(snapshot.canAccess(member.user_id, lesson.video_id), facts),
        watch_seconds: facts?.watch_seconds ?? 0,
        last_position_seconds: facts?.last_position_seconds ?? 0,
      };
    });
    const inScope = lessons.filter((l) => l.status !== "no_access");
    return {
      ...member,
      accessible_total: inScope.length,
      completed_count: inScope.filter((l) => l.status === "completed").length,
      total_watch_seconds: lessons.reduce((acc, l) => acc + l.watch_seconds, 0),
      lessons,
    };
  });

  const lessons = snapshot.lessons.map((lesson) => summarizeLesson(snapshot, lesson));
  return { summary: summarizeClass(snapshot.roster, lessons), lessons, students };
}

/**
 * Class-wide completion (the stat cells on the class page, statistics page, student insight and admin
 * HUD) plus per-lesson completed/eligible counts for the curriculum board's chips, from one name-free
 * snapshot. Takes the curriculum when the caller already fetches it (a pending promise is fine) so the
 * class page never reads it twice.
 */
export async function getClassCompletion(
  classId: string,
  options: { curriculum?: TopicWithChildren[] | Promise<TopicWithChildren[]> } = {},
): Promise<ClassCompletion> {
  const snapshot = await loadEngagementSnapshot(classId, { curriculum: options.curriculum, withProfiles: false });
  const lessons = snapshot.lessons.map((lesson) => summarizeLesson(snapshot, lesson));
  const lessonCounts: Record<string, LessonCompletionCount> = {};
  for (const lesson of lessons) {
    lessonCounts[lesson.video_id] = { completed: lesson.completed, eligible: lesson.eligible };
  }
  return { summary: summarizeClass(snapshot.roster, lessons), lesson_counts: lessonCounts };
}

/**
 * Who watched one lesson: every roster member's status, watch time, resume point and timestamps, plus
 * the lesson's summary, every node it sits in, and its reading-order neighbours for prev/next paging.
 * Null when the video isn't placed in this class (the page 404s).
 */
export async function getLessonViewers(classId: string, videoId: string): Promise<LessonViewersDetail | null> {
  const snapshot = await loadEngagementSnapshot(classId, { onlyVideoId: videoId });
  const index = snapshot.lessons.findIndex((l) => l.video_id === videoId);
  if (index === -1) return null;
  const lesson = snapshot.lessons[index];

  const viewers: LessonViewer[] = snapshot.roster.map((member) => {
    const facts = snapshot.progressOf(member.user_id, videoId);
    const status = statusOf(snapshot.canAccess(member.user_id, videoId), facts);
    const watchSeconds = facts?.watch_seconds ?? 0;
    return {
      student_id: member.user_id,
      name: member.name,
      first_name: member.first_name,
      last_name: member.last_name,
      display_name: member.display_name,
      avatar_url: member.avatar_url,
      is_student: member.is_student,
      access: member.access,
      status,
      watch_seconds: watchSeconds,
      last_position_seconds: facts?.last_position_seconds ?? 0,
      completed_at: facts?.completed_at ?? null,
      last_watched_at: facts?.last_watched_at ?? null,
      skipped_ahead:
        status === "completed" &&
        lesson.duration_seconds > 0 &&
        watchSeconds < lesson.duration_seconds * SKIPPED_AHEAD_RATIO,
    };
  });

  const toRef = (l: EngagementLesson | undefined): LessonRef | null =>
    l ? { video_id: l.video_id, title: l.title } : null;

  return {
    lesson: summarizeLesson(snapshot, lesson),
    placements: snapshot.placementPaths.get(videoId) ?? [],
    viewers,
    previous: toRef(snapshot.lessons[index - 1]),
    next: toRef(snapshot.lessons[index + 1]),
    total_lessons: snapshot.lessons.length,
  };
}
