import type { ClassPassItem, EnrollmentAccess } from "@/lib/types/database";

/** One place a video sits in a class's curriculum. `topic_id` is the PARENT topic for subtopic placements too. */
export interface PlacementContext {
  topic_id: string;
  subtopic_id: string | null;
}

/** The union of what a student's held Access Passes grant, keyed by library-item / node id. */
export interface PassGrants {
  topics: Set<string>;
  subtopics: Set<string>;
  videos: Set<string>;
}

export function emptyGrants(): PassGrants {
  return { topics: new Set(), subtopics: new Set(), videos: new Set() };
}

/** Folds pass items into a grant set. Note grants are ignored — notes carry no watch progress. */
export function addPassItems(
  grants: PassGrants,
  items: Array<Pick<ClassPassItem, "topic_id" | "subtopic_id" | "video_id">>,
): void {
  for (const item of items) {
    if (item.topic_id) grants.topics.add(item.topic_id);
    else if (item.subtopic_id) grants.subtopics.add(item.subtopic_id);
    else if (item.video_id) grants.videos.add(item.video_id);
  }
}

interface CurriculumShape {
  id: string;
  videos: Array<{ id: string }>;
  subtopics: Array<{ id: string; videos: Array<{ id: string }> }>;
}

/**
 * Every placement context of every video in a class curriculum. A library video can be placed in
 * several nodes of one class, and access is granted when ANY of them is covered — so accessibility
 * must see all of them, never just the first occurrence.
 */
export function collectPlacementContexts(curriculum: CurriculumShape[]): Map<string, PlacementContext[]> {
  const contexts = new Map<string, PlacementContext[]>();
  const record = (videoId: string, context: PlacementContext) => {
    const existing = contexts.get(videoId);
    if (existing) existing.push(context);
    else contexts.set(videoId, [context]);
  };
  for (const topic of curriculum) {
    for (const video of topic.videos) record(video.id, { topic_id: topic.id, subtopic_id: null });
    for (const subtopic of topic.subtopics) {
      for (const video of subtopic.videos) record(video.id, { topic_id: topic.id, subtopic_id: subtopic.id });
    }
  }
  return contexts;
}

/**
 * Whether an enrollment can open a video IN THIS CLASS — the TypeScript mirror of
 * internal.video_visible_in_class + internal.scoped_placement_access; keep the two in lockstep.
 * `full` ⇒ always. `scoped` ⇒ a direct video grant, or any placement whose parent topic (a topic grant
 * covers its whole subtree) or exact subtopic is granted. Fail-closed: scoped with no grants ⇒ false.
 */
export function isVideoAccessible(
  scope: EnrollmentAccess,
  grants: PassGrants | undefined,
  contexts: PlacementContext[] | undefined,
  videoId: string,
): boolean {
  if (scope === "full") return true;
  if (!grants) return false;
  if (grants.videos.has(videoId)) return true;
  return (contexts ?? []).some(
    (ctx) =>
      grants.topics.has(ctx.topic_id) || (ctx.subtopic_id !== null && grants.subtopics.has(ctx.subtopic_id)),
  );
}
