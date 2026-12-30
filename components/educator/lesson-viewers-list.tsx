"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ChevronRight, Copy, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { CurriculumSearchInput } from "@/components/classes/curriculum-item-row";
import { LESSON_STATUS_META, LessonStatusLabel } from "@/components/educator/lesson-status";
import { AccessChips } from "@/components/educator/access-chips";
import { cn } from "@/lib/utils";
import { formatClock, formatWatchTime, relativeTime } from "@/lib/utils/format";
import { whatsappHref } from "@/lib/utils/whatsapp";
import { backEntry, linkWithBack, type BackTrail } from "@/lib/navigation/back-trail";
import type { LessonStatus, LessonViewer } from "@/lib/queries/class-engagement";

type Filter = "all" | LessonStatus;

const FILTERS: Filter[] = ["all", "completed", "in_progress", "not_started", "no_access"];

const STATUS_ORDER: Record<LessonStatus, number> = {
  completed: 0,
  in_progress: 1,
  not_started: 2,
  no_access: 3,
};

/** Fixed locale + UTC so server and client render the same string (no hydration mismatch). */
const ABS_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

function formatAbsDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : ABS_DATE.format(date);
}

/** Within a status, the most useful order: freshest activity first for watchers, names otherwise. */
function compareViewers(a: LessonViewer, b: LessonViewer): number {
  const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
  if (byStatus !== 0) return byStatus;
  const recency = (v: LessonViewer) => (v.status === "completed" ? v.completed_at ?? v.last_watched_at : v.last_watched_at);
  if (a.status === "completed" || a.status === "in_progress") {
    const ra = recency(a) ?? "";
    const rb = recency(b) ?? "";
    if (ra !== rb) return rb.localeCompare(ra);
  }
  return a.name.localeCompare(b.name);
}

/** What the lesson + class are called and where the lesson lives, for the prefilled reminders. */
export interface ReminderContext {
  lessonTitle: string;
  className: string;
  /** Absolute URL of the lesson in this class — the student opens it straight from WhatsApp. */
  lessonUrl: string;
}

/**
 * The prefilled WhatsApp reminder for a viewer, or null when there is nothing to remind them about:
 * completed normally (done) or no access (a reminder would point at a lesson they cannot open). The
 * educator still reviews the text in WhatsApp before sending.
 */
function reminderText(viewer: LessonViewer, ctx: ReminderContext): string | null {
  const first = viewer.first_name?.trim() || viewer.name;
  const lesson = `"${ctx.lessonTitle}"`;
  switch (viewer.status) {
    case "not_started":
      return `Hi ${first}, just a reminder to watch ${lesson} for ${ctx.className} on VOETutor: ${ctx.lessonUrl}`;
    case "in_progress":
      return `Hi ${first}, you're partway through ${lesson} for ${ctx.className}. Pick up where you left off on VOETutor: ${ctx.lessonUrl}`;
    case "completed":
      return viewer.skipped_ahead
        ? `Hi ${first}, it looks like you skipped through ${lesson} for ${ctx.className}. Please give it a proper watch on VOETutor: ${ctx.lessonUrl}`
        : null;
    case "no_access":
      return null;
  }
}

function reminderHrefFor(viewer: LessonViewer, number: string | undefined, ctx: ReminderContext): string | null {
  const text = reminderText(viewer, ctx);
  return text ? whatsappHref(number, text) : null;
}

/**
 * Who watched one lesson: the roster filtered by status chips (which double as the legend), searchable
 * by name, each row opening the student's insight page. "Copy names" copies exactly the names on
 * screen — the fastest way to paste a reminder list into WhatsApp for the students who haven't
 * started. Completed rows flag a student who played under half the video (skipped ahead or used
 * "Mark as Complete"), so completion can be told apart from actually watching. Students with a
 * WhatsApp number who have something to catch up on get a one-tap reminder with a prefilled message
 * linking straight to the lesson.
 */
export function LessonViewersList({
  classId,
  videoId,
  trail,
  durationSeconds,
  viewers,
  whatsapp,
  reminder,
}: {
  classId: string;
  videoId: string;
  trail: BackTrail;
  durationSeconds: number;
  viewers: LessonViewer[];
  /** WhatsApp number per student id (class educator / admin read); empty hides the reminder buttons. */
  whatsapp: Record<string, string>;
  reminder: ReminderContext;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [copyState, setCopyState] = useState<"copied" | "failed" | null>(null);

  const counts = useMemo(() => {
    const out: Record<Filter, number> = { all: viewers.length, completed: 0, in_progress: 0, not_started: 0, no_access: 0 };
    for (const v of viewers) out[v.status] += 1;
    return out;
  }, [viewers]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return viewers
      .filter((v) => (filter === "all" || v.status === filter) && (!q || v.name.toLowerCase().includes(q)))
      .sort(compareViewers);
  }, [filter, query, viewers]);

  useEffect(() => {
    if (!copyState) return;
    const timer = window.setTimeout(() => setCopyState(null), 2500);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const changeFilter = (next: Filter) => {
    setFilter(next);
    setCopyState(null);
  };
  const changeQuery = (next: string) => {
    setQuery(next);
    setCopyState(null);
  };

  const copyNames = async () => {
    try {
      await navigator.clipboard.writeText(visible.map((v) => v.name).join("\n"));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  if (viewers.length === 0) {
    return <div className="p-8 text-center text-sm text-muted-foreground">No students enrolled yet.</div>;
  }

  const nameCount = `${visible.length} ${visible.length === 1 ? "name" : "names"}`;
  const reminderHrefs = new Map(
    visible.map((v) => [v.student_id, reminderHrefFor(v, whatsapp[v.student_id], reminder)] as const),
  );
  /* Reserve the button column on every row whenever any visible row has a reminder, so statuses line up. */
  const reserveReminderSlot = [...reminderHrefs.values()].some(Boolean);

  return (
    <div>
      <div className="space-y-3 border-b border-border p-4 sm:px-5">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Filter students by status">
          {FILTERS.filter((f) => f !== "no_access" || counts.no_access > 0).map((f) => {
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => changeFilter(f)}
                className={cn(
                  "inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:h-8",
                  active
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-card text-foreground/70 hover:bg-muted hover:text-foreground",
                )}
              >
                {f !== "all" && <span aria-hidden className={cn("h-2 w-2 rounded-full", LESSON_STATUS_META[f].dot)} />}
                {f === "all" ? "All" : LESSON_STATUS_META[f].label}
                <span className="tabular-nums text-xs opacity-70">{counts[f]}</span>
              </button>
            );
          })}
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <CurriculumSearchInput
              value={query}
              onChange={changeQuery}
              placeholder="Search students by name…"
              label="Search students"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={copyNames}
            disabled={visible.length === 0}
            className="w-full shrink-0 gap-2 sm:w-auto"
          >
            {copyState === "copied" ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
            {copyState === "copied"
              ? `Copied ${nameCount}`
              : copyState === "failed"
                ? "Couldn't copy — try again"
                : `Copy ${nameCount}`}
          </Button>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {`Showing ${visible.length} of ${viewers.length} students.`}
        {copyState === "copied" ? ` Copied ${nameCount} to the clipboard.` : ""}
      </p>

      {visible.length === 0 ? (
        <div className="p-8 text-center text-sm text-muted-foreground">
          {query.trim() ? "No students match your search." : "No students in this group."}
        </div>
      ) : (
        <ul>
          {visible.map((viewer) => (
            <li key={viewer.student_id} className="border-b border-border/50 last:border-0">
              <ViewerRow
                viewer={viewer}
                studentHref={linkWithBack(
                  backEntry.student(viewer.student_id, classId),
                  backEntry.viewers(classId, videoId),
                  trail,
                )}
                durationSeconds={durationSeconds}
                reminderHref={reminderHrefs.get(viewer.student_id) ?? null}
                reserveReminderSlot={reserveReminderSlot}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ViewerRow({
  viewer,
  studentHref,
  durationSeconds,
  reminderHref,
  reserveReminderSlot,
}: {
  viewer: LessonViewer;
  studentHref: string;
  durationSeconds: number;
  reminderHref: string | null;
  reserveReminderSlot: boolean;
}) {
  const body = (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <UserAvatar
          avatarUrl={viewer.avatar_url}
          firstName={viewer.first_name}
          lastName={viewer.last_name}
          displayName={viewer.display_name}
          size="sm"
        />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold break-words transition-colors group-hover:text-primary">
              {viewer.name}
            </span>
            <AccessChips access={viewer.access} />
          </p>
          <p className="text-xs text-muted-foreground">
            {viewer.last_watched_at ? `Last watched ${relativeTime(viewer.last_watched_at)}` : "No activity on this lesson"}
          </p>
        </div>
      </div>
      <div className="pl-12 text-sm sm:w-72 sm:shrink-0 sm:pl-0">
        <ViewerDetail viewer={viewer} durationSeconds={durationSeconds} />
      </div>
    </>
  );

  const rowClass = "flex min-w-0 flex-1 flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5";

  /* The WhatsApp button is a SIBLING of the row link, never nested inside it (no interactive-in-link). */
  return (
    <div className={cn("flex items-center", viewer.status === "no_access" && "opacity-60")}>
      {viewer.is_student ? (
        <Link
          href={studentHref}
          className={cn(rowClass, "group transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none")}
        >
          {body}
          <ChevronRight className="hidden h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" />
        </Link>
      ) : (
        <div className={rowClass}>{body}</div>
      )}
      {reminderHref ? (
        <div className="shrink-0 pr-3 sm:pr-4">
          <Button asChild variant="outline" size="icon" className="text-primary">
            <a
              href={reminderHref}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Send ${viewer.name} a WhatsApp reminder`}
              title={`Send ${viewer.name} a WhatsApp reminder`}
            >
              <MessageCircle />
            </a>
          </Button>
        </div>
      ) : reserveReminderSlot ? (
        <div aria-hidden className="w-[3.25rem] shrink-0" />
      ) : null}
    </div>
  );
}

function ViewerDetail({ viewer, durationSeconds }: { viewer: LessonViewer; durationSeconds: number }) {
  switch (viewer.status) {
    case "completed": {
      const date = formatAbsDate(viewer.completed_at);
      return (
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2">
            <LessonStatusLabel status="completed" />
            {date && <span className="text-xs text-muted-foreground">{date}</span>}
          </div>
          {viewer.skipped_ahead ? (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                Only played {formatWatchTime(viewer.watch_seconds)} of {formatWatchTime(durationSeconds)}
              </span>
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">Watched {formatWatchTime(viewer.watch_seconds)}</p>
          )}
        </div>
      );
    }
    case "in_progress": {
      const pct =
        durationSeconds > 0 ? Math.min(100, Math.round((viewer.last_position_seconds / durationSeconds) * 100)) : null;
      return (
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <LessonStatusLabel status="in_progress" />
            {pct !== null && <span className="text-xs tabular-nums text-muted-foreground">{pct}%</span>}
          </div>
          {pct !== null && (
            <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-muted">
              <div className={cn("h-full", LESSON_STATUS_META.in_progress.dot)} style={{ width: `${pct}%` }} />
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Stopped at {formatClock(viewer.last_position_seconds)}
            {durationSeconds > 0 ? ` of ${formatClock(durationSeconds)}` : ""} · watched{" "}
            {formatWatchTime(viewer.watch_seconds)}
          </p>
        </div>
      );
    }
    case "not_started":
      return <LessonStatusLabel status="not_started" />;
    case "no_access":
      return (
        <div className="space-y-0.5">
          <LessonStatusLabel status="no_access" />
          <p className="text-xs text-muted-foreground">Not included in their Access Pass</p>
        </div>
      );
  }
}
