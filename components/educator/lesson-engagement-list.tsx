"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, PlayCircle } from "lucide-react";

import { cn } from "@/lib/utils";
import { formatWatchTime } from "@/lib/utils/format";
import { backEntry, linkWithBack, type BackTrail } from "@/lib/navigation/back-trail";
import { CurriculumSearchInput } from "@/components/classes/curriculum-item-row";
import { EngagementBar } from "@/components/educator/lesson-status";
import type { LessonEngagementSummary } from "@/lib/queries/class-engagement";

type SortMode = "course" | "attention";

const SORT_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: "course", label: "Course order" },
  { value: "attention", label: "Least watched" },
];

/** Lowest completion first; lessons nobody can open sink to the end rather than reading as 0%. */
function attentionKey(lesson: LessonEngagementSummary): number {
  return lesson.eligible === 0 ? Number.POSITIVE_INFINITY : lesson.completed / lesson.eligible;
}

function durationLabel(seconds: number): string | null {
  if (seconds <= 0) return null;
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * The "By lesson" lens of the class statistics: every lesson with how many of the students who can
 * open it have completed it, how many stopped partway, and total watch time — each row opening the
 * per-lesson viewers page. Course order groups rows under their topic; "Least watched" flattens the
 * list so the lessons students are skipping surface first. Search matches lesson, topic and subtopic.
 */
export function LessonEngagementList({
  classId,
  lessons,
  rosterSize,
  trail,
}: {
  classId: string;
  lessons: LessonEngagementSummary[];
  rosterSize: number;
  trail: BackTrail;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortMode>("course");

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const hits = q
      ? lessons.filter((l) =>
          [l.title, l.topic_title, l.subtopic_title ?? ""].some((s) => s.toLowerCase().includes(q)),
        )
      : lessons;
    if (sort === "course") return hits;
    return [...hits].sort((a, b) => attentionKey(a) - attentionKey(b) || a.position - b.position);
  }, [lessons, query, sort]);

  const groups = useMemo(() => {
    if (sort !== "course") return [{ key: "all", title: null as string | null, lessons: visible }];
    const out: Array<{ key: string; title: string | null; lessons: LessonEngagementSummary[] }> = [];
    for (const lesson of visible) {
      const last = out[out.length - 1];
      if (last && last.key === lesson.topic_id) last.lessons.push(lesson);
      else out.push({ key: lesson.topic_id, title: lesson.topic_title, lessons: [lesson] });
    }
    return out;
  }, [sort, visible]);

  if (lessons.length === 0) {
    return <div className="p-8 text-center text-sm text-muted-foreground">No lessons in this class yet.</div>;
  }

  return (
    <div>
      <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:px-5">
        <div className="min-w-0 flex-1">
          <CurriculumSearchInput
            value={query}
            onChange={setQuery}
            placeholder="Search lessons or topics…"
            label="Search lessons"
          />
        </div>
        <div
          role="group"
          aria-label="Sort lessons"
          className="inline-flex h-12 shrink-0 self-start rounded-lg bg-muted p-[3px] sm:h-9 sm:self-auto"
        >
          {SORT_OPTIONS.map((option) => {
            const active = sort === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setSort(option.value)}
                className={cn(
                  "rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                  active ? "bg-background text-foreground shadow-sm" : "text-foreground/60 hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {query.trim() ? `${visible.length} ${visible.length === 1 ? "lesson" : "lessons"} match` : ""}
      </p>

      {visible.length === 0 ? (
        <div className="p-8 text-center text-sm text-muted-foreground">No lessons match your search.</div>
      ) : (
        groups.map((group) => (
          <section key={group.key}>
            {group.title !== null && (
              <h3 className="border-b border-border/50 bg-muted/20 px-4 py-2 text-xs font-bold uppercase tracking-wider text-muted-foreground break-words sm:px-5">
                {group.title}
              </h3>
            )}
            <ul>
              {group.lessons.map((lesson) => (
                <li key={lesson.video_id} className="border-b border-border/50 last:border-0">
                  <LessonRow
                    classId={classId}
                    lesson={lesson}
                    rosterSize={rosterSize}
                    showTopic={sort !== "course"}
                    trail={trail}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

function LessonRow({
  classId,
  lesson,
  rosterSize,
  showTopic,
  trail,
}: {
  classId: string;
  lesson: LessonEngagementSummary;
  rosterSize: number;
  showTopic: boolean;
  trail: BackTrail;
}) {
  const place = showTopic
    ? [lesson.topic_title, lesson.subtopic_title].filter(Boolean).join(" › ")
    : lesson.subtopic_title;
  const meta = [place, durationLabel(lesson.duration_seconds)].filter(Boolean).join(" · ");

  return (
    <Link
      href={linkWithBack(backEntry.viewers(classId, lesson.video_id), backEntry.stats(classId), trail)}
      className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none sm:px-5"
    >
      <PlayCircle className="mt-0.5 h-4 w-4 shrink-0 self-start text-muted-foreground transition-colors group-hover:text-primary sm:mt-0 sm:self-center" />
      <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-6">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium break-words transition-colors group-hover:text-primary">{lesson.title}</p>
          {meta && <p className="mt-0.5 text-xs text-muted-foreground break-words">{meta}</p>}
        </div>
        <div className="mt-2 shrink-0 sm:mt-0 sm:w-48">
          {lesson.eligible === 0 ? (
            <p className="text-xs text-muted-foreground">
              {rosterSize === 0 ? "No students enrolled" : "No students can open this lesson"}
            </p>
          ) : (
            <>
              <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  <span className="font-bold tabular-nums text-foreground">
                    {lesson.completed}/{lesson.eligible}
                  </span>{" "}
                  completed
                </span>
                <span className="tabular-nums">{lesson.completion_percent}%</span>
              </div>
              <EngagementBar
                className="mt-1.5"
                completed={lesson.completed}
                inProgress={lesson.in_progress}
                eligible={lesson.eligible}
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {lesson.in_progress > 0 ? `${lesson.in_progress} in progress · ` : ""}
                {lesson.completed + lesson.in_progress === 0
                  ? "No views yet"
                  : `${formatWatchTime(lesson.watch_seconds)} watched`}
              </p>
            </>
          )}
        </div>
      </div>
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}
