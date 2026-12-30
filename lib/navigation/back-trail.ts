/**
 * Back links that return to where the viewer came from. A page receives `?back=<entry>_<entry>`, newest
 * first; each entry is a key from the closed set below plus its UUID ids, split by `.` (for example
 * `back=class.<uuid>_classes`). Raw paths and URLs are never accepted: anything malformed makes the
 * whole param read as empty, and the page uses its own fallback.
 *
 * The trail is navigation only. It carries no authority: no guard may read it, and the page it points at
 * always enforces its own access. Safe in both server and client components.
 */

const PAGES = {
  classes: { idCount: 0, path: () => "/classes", label: "Back to All Classes" },
  reports: { idCount: 0, path: () => "/reports", label: "Back to Reports" },
  class: { idCount: 1, path: ([classId]: string[]) => `/class/${classId}`, label: "Back to Class" },
  roster: { idCount: 1, path: ([classId]: string[]) => `/class/${classId}/students`, label: "Back to Manage Students" },
  stats: { idCount: 1, path: ([classId]: string[]) => `/statistics/${classId}`, label: "Back to Class Statistics" },
  "stats-students": {
    idCount: 1,
    path: ([classId]: string[]) => `/statistics/${classId}?view=students`,
    label: "Back to Class Statistics",
  },
  viewers: {
    idCount: 2,
    path: ([classId, videoId]: string[]) => `/statistics/${classId}/lessons/${videoId}`,
    label: "Back to Lesson Viewers",
  },
  student: {
    idCount: 2,
    path: ([studentId, classId]: string[]) => `/students/${studentId}?class=${classId}`,
    label: "Back to Student",
  },
  "admin-student": {
    idCount: 1,
    path: ([studentId]: string[]) => `/admin/students/${studentId}`,
    label: "Back to Manage Student",
  },
  "admin-educator": {
    idCount: 1,
    path: ([educatorId]: string[]) => `/admin/educators/${educatorId}`,
    label: "Back to Manage Educator",
  },
} as const;

type BackKey = keyof typeof PAGES;

/** One page in a trail. Build it with `backEntry`, never by hand. */
export interface BackEntry {
  key: BackKey;
  ids: string[];
}

/** Newest first. Plain data, so a server page can pass it to a client list as a prop. */
export type BackTrail = BackEntry[];

export interface BackLink {
  href: string;
  label: string;
}

/** The shape of the `back` search param as Next.js hands it to a page. */
export type BackParam = string | string[] | undefined;

const ENTRY_SEPARATOR = "_";
const FIELD_SEPARATOR = ".";
const MAX_ENTRIES = 6;
const MAX_LENGTH = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEYS = Object.keys(PAGES) as BackKey[];

export const backEntry = {
  classes: (): BackEntry => ({ key: "classes", ids: [] }),
  reports: (): BackEntry => ({ key: "reports", ids: [] }),
  class: (classId: string): BackEntry => ({ key: "class", ids: [classId] }),
  roster: (classId: string): BackEntry => ({ key: "roster", ids: [classId] }),
  stats: (classId: string): BackEntry => ({ key: "stats", ids: [classId] }),
  /** The same page as `stats`, returning to its "By student" tab. */
  statsStudents: (classId: string): BackEntry => ({ key: "stats-students", ids: [classId] }),
  viewers: (classId: string, videoId: string): BackEntry => ({ key: "viewers", ids: [classId, videoId] }),
  /** `classId` is the class tab to open on the student page. */
  student: (studentId: string, classId: string): BackEntry => ({ key: "student", ids: [studentId, classId] }),
  adminStudent: (studentId: string): BackEntry => ({ key: "admin-student", ids: [studentId] }),
  adminEducator: (educatorId: string): BackEntry => ({ key: "admin-educator", ids: [educatorId] }),
};

function parseEntry(raw: string): BackEntry | null {
  const [name, ...ids] = raw.split(FIELD_SEPARATOR);
  const key = KEYS.find((candidate) => candidate === name);
  if (!key || ids.length !== PAGES[key].idCount || !ids.every((id) => UUID.test(id))) return null;
  return { key, ids: ids.map((id) => id.toLowerCase()) };
}

/** Reads the `back` param. Any invalid part empties the whole trail, so the page uses its fallback. */
export function parseBackTrail(raw: BackParam): BackTrail {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_LENGTH) return [];
  const parts = raw.split(ENTRY_SEPARATOR);
  if (parts.length > MAX_ENTRIES) return [];
  const trail: BackTrail = [];
  for (const part of parts) {
    const entry = parseEntry(part);
    if (!entry) return [];
    trail.push(entry);
  }
  return trail;
}

function pathOf(entry: BackEntry): string {
  return PAGES[entry.key].path(entry.ids);
}

/** Tabs of one page (`?view=`, `?class=`) count as the same page. */
function indexOfPage(trail: BackTrail, entry: BackEntry): number {
  const page = (candidate: BackEntry) => pathOf(candidate).split("?")[0].toLowerCase();
  return trail.findIndex((candidate) => page(candidate) === page(entry));
}

/** A link to `target` that keeps `trail` as it is, for moving sideways (a pager between siblings). */
export function hrefWithTrail(target: BackEntry, trail: BackTrail): string {
  const path = pathOf(target);
  if (trail.length === 0) return path;
  const value = trail
    .slice(0, MAX_ENTRIES)
    .map((entry) => [entry.key, ...entry.ids].join(FIELD_SEPARATOR))
    .join(ENTRY_SEPARATOR);
  return `${path}${path.includes("?") ? "&" : "?"}back=${value}`;
}

/** The back button: the newest entry with the rest of the trail, or `fallback` when there is none. */
export function resolveBack(trail: BackTrail, fallback: BackLink): BackLink {
  const [head, ...rest] = trail;
  return head ? { href: hrefWithTrail(head, rest), label: PAGES[head.key].label } : fallback;
}

/**
 * A link from the page `self` to `target` whose back button returns to `self`. When `target` is already
 * in the trail the link unwinds to it instead, so pages that link to each other never grow the trail.
 * Past the depth cap the oldest entries drop off.
 */
export function linkWithBack(target: BackEntry, self: BackEntry, trail: BackTrail = []): string {
  const targetIndex = indexOfPage(trail, target);
  if (targetIndex !== -1) return hrefWithTrail(target, trail.slice(targetIndex + 1));
  const selfIndex = indexOfPage(trail, self);
  return hrefWithTrail(target, [self, ...trail.slice(selfIndex + 1)]);
}
