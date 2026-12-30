import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight, Clock, ExternalLink, EyeOff, PlayCircle } from "lucide-react";

import { getCurrentProfile } from "@/lib/queries/profile";
import { getClassById } from "@/lib/queries/classes";
import { getLessonViewers, type LessonRef } from "@/lib/queries/class-engagement";
import { getClassStudentWhatsApp } from "@/lib/queries/student-contacts";
import { SITE_URL } from "@/lib/config/site";
import { formatWatchTime } from "@/lib/utils/format";
import {
  backEntry,
  hrefWithTrail,
  parseBackTrail,
  resolveBack,
  type BackParam,
  type BackTrail,
} from "@/lib/navigation/back-trail";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { EngagementBar, LESSON_STATUS_META } from "@/components/educator/lesson-status";
import { LessonViewersList } from "@/components/educator/lesson-viewers-list";
import { cn } from "@/lib/utils";

const NOT_READY_LABEL: Record<string, string> = {
  uploading: "Uploading",
  queued: "Queued",
  processing: "Processing",
  errored: "Failed to process",
};

/**
 * Who watched one lesson (the reverse of the per-student insight): the lesson's completion summary,
 * then every enrolled student with their status, resume point and watch time — filterable by status,
 * searchable, and copyable as a name list for reminders. Prev/next page through the class in reading
 * order so an educator can walk the whole curriculum without bouncing back to the list. Guard is
 * identical to the class statistics page (owning educator or admin); every read rides existing RLS.
 */
export default async function LessonViewersPage({
  params,
  searchParams,
}: {
  params: Promise<{ classId: string; videoId: string }>;
  searchParams: Promise<{ back?: BackParam }>;
}) {
  const { classId, videoId } = await params;
  const profile = await getCurrentProfile();
  if (!profile) redirect("/auth/login");
  if (profile.role === "educator" && !profile.is_approved) redirect("/pending");
  if (profile.role !== "educator" && profile.role !== "admin") redirect("/dashboard");

  const cls = await getClassById(classId);
  if (!cls) notFound();
  if (profile.role === "educator" && cls.educator_id !== profile.id) redirect("/dashboard");

  const [detail, contacts] = await Promise.all([
    getLessonViewers(classId, videoId),
    getClassStudentWhatsApp(classId),
  ]);
  if (!detail) notFound();
  const { lesson, placements, viewers, previous, next, total_lessons } = detail;

  const primaryPlace = [lesson.topic_title, lesson.subtopic_title].filter(Boolean).join(" › ");
  const otherPlaces = placements
    .slice(1)
    .map((p) => [p.topic_title, p.subtopic_title].filter(Boolean).join(" › "));
  const notReady = NOT_READY_LABEL[lesson.status];
  const trail = parseBackTrail((await searchParams).back);
  const back = resolveBack(trail, { href: `/statistics/${classId}`, label: "All lessons" });

  return (
    <div className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto max-w-5xl mx-auto w-full space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href={back.href}>
          <Button variant="ghost" size="sm" className="gap-2 text-muted-foreground hover:text-foreground -ml-2">
            <ArrowLeft className="w-4 h-4" />
            {back.label}
          </Button>
        </Link>
        <nav aria-label="Lesson pager" className="flex items-center gap-1">
          <PagerLink classId={classId} lesson={previous} direction="previous" trail={trail} />
          <span className="px-2 text-sm tabular-nums text-muted-foreground">
            <span className="sr-only">Lesson </span>
            {lesson.position}
            <span className="hidden sm:inline"> of </span>
            <span className="sm:hidden"> / </span>
            {total_lessons}
          </span>
          <PagerLink classId={classId} lesson={next} direction="next" trail={trail} />
        </nav>
      </div>

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground break-words">
            {cls.title}
            {primaryPlace ? <> · {primaryPlace}</> : null}
          </p>
          <h1 className="mt-1 flex min-w-0 items-start gap-3 text-2xl font-bold tracking-tight sm:text-3xl">
            <PlayCircle className="mt-1 w-6 h-6 sm:w-7 sm:h-7 text-primary shrink-0" />
            <span className="min-w-0 break-words">{lesson.title}</span>
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            {lesson.duration_seconds > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded border border-border bg-background px-2 py-0.5">
                <Clock className="h-3.5 w-3.5" />
                {formatWatchTime(lesson.duration_seconds)}
              </span>
            )}
            {notReady && (
              <Badge
                variant="secondary"
                className={cn(
                  "uppercase tracking-wider font-bold",
                  lesson.status === "errored" ? "bg-destructive/10 text-destructive" : "bg-muted text-muted-foreground",
                )}
              >
                {notReady}
              </Badge>
            )}
            {otherPlaces.length > 0 && <span className="break-words">Also in {otherPlaces.join(", ")}</span>}
          </div>
        </div>
        <Link href={`/lesson/${lesson.video_id}?from=${classId}`} className="w-full shrink-0 sm:w-auto">
          <Button variant="outline" className="w-full gap-2 sm:w-auto">
            <ExternalLink className="w-4 h-4" />
            Open lesson
          </Button>
        </Link>
      </div>

      <Card className="gap-0 border-border bg-card p-5 shadow-sm sm:p-6">
        {lesson.eligible === 0 ? (
          <p className="text-sm text-muted-foreground">
            {viewers.length === 0
              ? "No students are enrolled in this class yet."
              : "None of the enrolled students can open this lesson with their current Access Pass."}
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Completed</p>
                <p className="mt-1 text-3xl font-black tabular-nums">
                  {lesson.completed}
                  <span className="text-lg font-bold text-muted-foreground"> / {lesson.eligible}</span>
                </p>
                <p className="text-sm text-muted-foreground">
                  {lesson.eligible === 1 ? "student" : "students"} · {lesson.completion_percent}%
                </p>
              </div>
              <dl className="grid grid-cols-3 gap-4 sm:gap-8">
                <SummaryStat label="In progress" value={lesson.in_progress} dot={LESSON_STATUS_META.in_progress.dot} />
                <SummaryStat label="Not started" value={lesson.not_started} dot={LESSON_STATUS_META.not_started.dot} />
                <div>
                  <dt className="text-xs text-muted-foreground">Watch time</dt>
                  <dd className="mt-0.5 text-lg font-bold tabular-nums">
                    {lesson.watch_seconds > 0 ? formatWatchTime(lesson.watch_seconds) : "—"}
                  </dd>
                </div>
              </dl>
            </div>
            <EngagementBar
              className="mt-5 h-2.5"
              completed={lesson.completed}
              inProgress={lesson.in_progress}
              eligible={lesson.eligible}
            />
          </>
        )}
        {lesson.no_access > 0 && (
          <p className="mt-4 flex items-start gap-1.5 text-xs text-muted-foreground">
            <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {lesson.no_access === 1
              ? "1 student's Access Pass doesn't include this lesson, so they aren't counted above."
              : `${lesson.no_access} students' Access Passes don't include this lesson, so they aren't counted above.`}
          </p>
        )}
      </Card>

      <Card className="gap-0 overflow-hidden border-border bg-card py-0 shadow-sm">
        <div className="border-b border-border p-5">
          <h2 className="text-lg font-bold">Students</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Filter by status, then send a WhatsApp reminder or copy the names. Open a student for their full
            progress.
          </p>
        </div>
        <LessonViewersList
          classId={classId}
          videoId={lesson.video_id}
          trail={trail}
          durationSeconds={lesson.duration_seconds}
          viewers={viewers}
          whatsapp={Object.fromEntries(contacts)}
          reminder={{
            lessonTitle: lesson.title,
            className: cls.title,
            lessonUrl: `${SITE_URL}/lesson/${lesson.video_id}?from=${classId}`,
          }}
        />
      </Card>
    </div>
  );
}

function SummaryStat({ label, value, dot }: { label: string; value: number; dot: string }) {
  return (
    <div>
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden className={cn("h-2 w-2 rounded-full", dot)} />
        {label}
      </dt>
      <dd className="mt-0.5 text-lg font-bold tabular-nums">{value}</dd>
    </div>
  );
}

function PagerLink({
  classId,
  lesson,
  direction,
  trail,
}: {
  classId: string;
  lesson: LessonRef | null;
  direction: "previous" | "next";
  trail: BackTrail;
}) {
  const Icon = direction === "previous" ? ChevronLeft : ChevronRight;
  const label = direction === "previous" ? "Previous lesson" : "Next lesson";
  if (!lesson) {
    return (
      <Button variant="outline" size="icon" disabled aria-label={label}>
        <Icon className="h-4 w-4" />
      </Button>
    );
  }
  return (
    <Button asChild variant="outline" size="icon">
      <Link
        href={hrefWithTrail(backEntry.viewers(classId, lesson.video_id), trail)}
        aria-label={`${label}: ${lesson.title}`}
        title={lesson.title}
      >
        <Icon className="h-4 w-4" />
      </Link>
    </Button>
  );
}
