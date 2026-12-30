import "server-only";

import { cache } from "react";

import { CloudflareApiError, getStorageUsage, type StreamStorageUsage } from "@/lib/cloudflare/client";
import { getCurrentProfile } from "@/lib/queries/profile";
import { chunk, selectAllPages } from "@/lib/supabase/paginate";
import { createClient } from "@/lib/supabase/server";
import type { VideoStatus } from "@/lib/types/database";
import { getDisplayName, intervalToSeconds } from "@/lib/utils/format";

async function callerIsAdmin(): Promise<boolean> {
  const profile = await getCurrentProfile();
  return profile?.role === "admin";
}

export type SiteStorageUsage =
  | { status: "ok"; usage: StreamStorageUsage }
  | { status: "unavailable" }
  | { status: "forbidden" };

/**
 * Cloudflare's own site-wide storage figures, for admins only. This is the one caller of
 * getStorageUsage, and the admin check runs before it, so no other role can trigger the request.
 * Cached per render: however many components ask, Cloudflare is called once. Degrades to
 * "unavailable" on any failure, because it is a panel inside bigger pages.
 */
export const getSiteStorageUsage = cache(async (): Promise<SiteStorageUsage> => {
  if (!(await callerIsAdmin())) return { status: "forbidden" };
  try {
    return { status: "ok", usage: await getStorageUsage() };
  } catch (cause) {
    console.error(
      "[storage-usage] Cloudflare figures unavailable, status:",
      cause instanceof CloudflareApiError ? cause.status : "unknown",
    );
    return { status: "unavailable" };
  }
});

export interface VideoTally {
  count: number;
  seconds: number;
}

export interface EducatorStorageRow {
  ownerId: string;
  /** Null when the name could not be read; the row still counts. */
  name: string | null;
  totalSeconds: number;
  /** Every video, including those with no usable length. */
  videoCount: number;
  inClass: VideoTally;
  notInClass: VideoTally;
  /** Still uploading, queued or processing, so no length yet. Not in either tally. */
  pendingCount: number;
  /** Failed videos, which Cloudflare does not count as storage. Not in either tally. */
  failedCount: number;
  /** Finished videos with no recorded length. Not in either tally. */
  noLengthCount: number;
}

interface VideoRow {
  id: string;
  owner_id: string;
  status: VideoStatus;
  duration: string | null;
}

interface NameRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
}

/**
 * Video minutes per educator from VOETutor's own records, highest first. Reads with the signed-in
 * admin's session. THROWS for a non-admin caller (RLS would hand back a misleading partial list) and on
 * a failed videos or placements read (a short list would be a lie). A failed name read only blanks names.
 */
export async function getStorageByEducator(): Promise<EducatorStorageRow[]> {
  if (!(await callerIsAdmin())) throw new Error("Admin access required.");
  const supabase = await createClient();

  const [videos, placements] = await Promise.all([
    selectAllPages<VideoRow>((from, to) =>
      supabase
        .from("videos")
        .select("id, owner_id, status, duration")
        .order("id", { ascending: true })
        .range(from, to),
    ),
    selectAllPages<{ video_id: string }>((from, to) =>
      supabase
        .from("video_placements")
        .select("id, video_id")
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  const placedIds = new Set(placements.map((row) => row.video_id));
  const byOwner = new Map<string, EducatorStorageRow>();

  for (const video of videos) {
    let row = byOwner.get(video.owner_id);
    if (!row) {
      row = {
        ownerId: video.owner_id,
        name: null,
        totalSeconds: 0,
        videoCount: 0,
        inClass: { count: 0, seconds: 0 },
        notInClass: { count: 0, seconds: 0 },
        pendingCount: 0,
        failedCount: 0,
        noLengthCount: 0,
      };
      byOwner.set(video.owner_id, row);
    }
    row.videoCount += 1;

    if (video.status === "errored") {
      row.failedCount += 1;
      continue;
    }
    const seconds = intervalToSeconds(video.duration);
    if (seconds <= 0) {
      if (video.status === "ready") row.noLengthCount += 1;
      else row.pendingCount += 1;
      continue;
    }
    const tally = placedIds.has(video.id) ? row.inClass : row.notInClass;
    tally.count += 1;
    tally.seconds += seconds;
    row.totalSeconds += seconds;
  }

  const nameBatches = await Promise.all(
    chunk([...byOwner.keys()]).map((ids) =>
      supabase.from("profiles_public").select("id, first_name, last_name, display_name").in("id", ids),
    ),
  );
  for (const { data } of nameBatches) {
    for (const profile of (data ?? []) as NameRow[]) {
      const row = byOwner.get(profile.id);
      if (row) row.name = getDisplayName(profile.first_name, profile.last_name, profile.display_name);
    }
  }

  return [...byOwner.values()].sort(
    (a, b) =>
      b.totalSeconds - a.totalSeconds ||
      b.videoCount - a.videoCount ||
      (a.name ?? "").localeCompare(b.name ?? ""),
  );
}
