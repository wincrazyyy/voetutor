import type { ReactNode } from "react";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, BarChart3, BookOpen } from "lucide-react";

import { getCurrentProfile } from "@/lib/queries/profile";
import { getClassById } from "@/lib/queries/classes";
import { countUnansweredPosts } from "@/lib/queries/educator";
import { getClassEngagement } from "@/lib/queries/class-engagement";
import { watchTotalParts } from "@/lib/utils/format";
import { backEntry, linkWithBack, parseBackTrail, resolveBack, type BackParam } from "@/lib/navigation/back-trail";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StudentProgressList } from "@/components/educator/student-progress-list";
import { LessonEngagementList } from "@/components/educator/lesson-engagement-list";
import { ClassEngagementTabs } from "@/components/educator/class-engagement-tabs";

export default async function ClassStatisticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ view?: string | string[]; back?: BackParam }>;
}) {
  const [{ classId }, { view, back: backParam }] = await Promise.all([params, searchParams]);
  const profile = await getCurrentProfile();
  if (!profile) redirect("/auth/login");
  if (profile.role === "educator" && !profile.is_approved) redirect("/pending");
  if (profile.role !== "educator" && profile.role !== "admin") redirect("/dashboard");

  const cls = await getClassById(classId);
  if (!cls) notFound();
  if (profile.role === "educator" && cls.educator_id !== profile.id) redirect("/dashboard");

  const [engagement, unansweredPosts] = await Promise.all([
    getClassEngagement(classId),
    countUnansweredPosts(classId),
  ]);
  const summary = engagement.summary;
  const watch = watchTotalParts(summary.total_watch_seconds);
  const hasPasses = summary.pass_students > 0;
  const trail = parseBackTrail(backParam);
  const back = resolveBack(trail, { href: "/statistics", label: "Back to Statistics" });

  return (
    <div className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto max-w-5xl mx-auto w-full space-y-8">
      <div>
        <div className="mb-6 flex flex-wrap items-center gap-2">
          <Link href={back.href}>
            <Button variant="ghost" size="sm" className="gap-2 text-muted-foreground hover:text-foreground -ml-2">
              <ArrowLeft className="w-4 h-4" />
              {back.label}
            </Button>
          </Link>
          <Link href={linkWithBack(backEntry.class(classId), backEntry.stats(classId), trail)} className="ml-auto">
            <Button variant="ghost" size="sm" className="gap-2 text-muted-foreground hover:text-foreground">
              <BookOpen className="w-4 h-4" />
              Manage class
            </Button>
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 mb-2">
          <h1 className="flex min-w-0 items-center gap-3 text-2xl font-bold tracking-tight sm:text-3xl">
            <BarChart3 className="w-6 h-6 sm:w-7 sm:h-7 text-primary shrink-0" />
            <span className="min-w-0 break-words">Class Statistics</span>
          </h1>
          <Badge variant="outline" className="text-primary border-primary/30 bg-primary/5 uppercase tracking-wider font-bold">
            {cls.code}
          </Badge>
        </div>
        <p className="text-muted-foreground">Engagement and progress metrics across {cls.title}.</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3">
        <StatCell
          label="Enrolled Students"
          value={summary.total_students}
          hint={
            summary.total_students === 0
              ? undefined
              : hasPasses
                ? `${summary.full_access_students} full access · ${summary.pass_students} on a pass`
                : "All on full access"
          }
        />
        <StatCell label="Lessons Available" value={summary.total_videos} />
        <StatCell
          label="Total Completions"
          value={summary.total_completions}
          hint={hasPasses ? "Within each student's access" : undefined}
        />
        <StatCell
          label="Average Completion Rate"
          value={`${summary.average_completion_rate}%`}
          hint={hasPasses ? "Per student's accessible lessons" : undefined}
        />
        <StatCell
          label="Total Watch Time"
          value={
            <>
              {watch.value}
              <span className="text-sm font-medium text-muted-foreground"> {watch.unit}</span>
            </>
          }
        />
        <StatCell label="Open Forum Threads" value={unansweredPosts} />
      </div>

      <ClassEngagementTabs
        initialView={view === "students" ? "students" : "lessons"}
        lessonCount={engagement.lessons.length}
        studentCount={summary.total_students}
        lessons={
          <Card className="gap-0 overflow-hidden border-border bg-card py-0 shadow-sm">
            <div className="border-b border-border p-5">
              <h2 className="text-lg font-bold">Who watched each lesson</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Open a lesson to see exactly which students completed it, who stopped partway, and who
                hasn&apos;t started. Students outside a lesson&apos;s Access Pass aren&apos;t counted.
              </p>
            </div>
            <LessonEngagementList
              classId={classId}
              lessons={engagement.lessons}
              rosterSize={summary.total_students}
              trail={trail}
            />
          </Card>
        }
        students={
          <Card className="gap-0 overflow-hidden border-border bg-card py-0 shadow-sm">
            <div className="border-b border-border p-5">
              <h2 className="text-lg font-bold">What each student watched</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">
                Expand a student to see their per-lesson status, watch time, and resume position — or open
                their full profile for the deep view.
              </p>
            </div>
            <StudentProgressList students={engagement.students} classId={classId} trail={trail} />
          </Card>
        }
      />
    </div>
  );
}

function StatCell({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <Card className="gap-3 p-4 border-border bg-card shadow-sm sm:gap-6 sm:p-5">
      <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider mb-2">{label}</div>
      <div className="mt-auto">
        <div className="text-xl font-black sm:text-2xl">{value}</div>
        {/* Every cell reserves the same two-line hint zone, so values line up across a row whether or
            not that cell has a hint. */}
        <div className="mt-1 min-h-8 text-xs text-muted-foreground">{hint}</div>
      </div>
    </Card>
  );
}
