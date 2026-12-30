"use client";

import Link from "next/link";
import { ArrowUpRight, Clock } from "lucide-react";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { UserAvatar } from "@/components/ui/user-avatar";
import { LessonStatusLabel } from "@/components/educator/lesson-status";
import { AccessChips } from "@/components/educator/access-chips";
import { cn } from "@/lib/utils";
import { formatWatchTime } from "@/lib/utils/format";
import { backEntry, linkWithBack, type BackTrail } from "@/lib/navigation/back-trail";
import type { StudentRosterRow } from "@/lib/queries/class-engagement";

/**
 * The "By student" lens of the class statistics: one expandable row per enrolled student with their
 * per-lesson status. Completion uses the ACCESSIBLE denominator — lessons outside a scoped student's
 * Access Pass render greyed "No access" rows — so it agrees exactly with the "By lesson" lens. Each
 * lesson title opens that lesson's viewers page; the arrow opens the student's full insight page.
 */
export function StudentProgressList({
  students,
  classId,
  trail,
}: {
  students: StudentRosterRow[];
  classId: string;
  trail: BackTrail;
}) {
  const self = backEntry.statsStudents(classId);

  if (students.length === 0) {
    return <div className="p-8 text-center text-sm text-muted-foreground">No students enrolled yet.</div>;
  }

  return (
    <Accordion type="single" collapsible className="w-full">
      {students.map((student) => {
        const completionPct =
          student.accessible_total === 0
            ? 0
            : Math.round((student.completed_count / student.accessible_total) * 100);
        return (
          <AccordionItem key={student.user_id} value={student.user_id} className="border-border">
            <div className="flex items-center pr-3 sm:pr-4">
              <div className="min-w-0 flex-1">
                <AccordionTrigger className="px-5 py-4 hover:no-underline hover:bg-muted/30">
                  <div className="flex items-center gap-3 w-full pr-1 sm:gap-4 sm:pr-4">
                    <UserAvatar
                      avatarUrl={student.avatar_url}
                      firstName={student.first_name}
                      lastName={student.last_name}
                      displayName={student.display_name}
                      size="sm"
                    />
                    <div className="flex flex-col items-start min-w-0">
                      <span className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-bold text-foreground truncate">{student.name}</span>
                        <AccessChips access={student.access} />
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {student.accessible_total === 0 ? (
                          "No accessible lessons"
                        ) : (
                          <>
                            {student.completed_count} / {student.accessible_total}{" "}
                            <span className="whitespace-nowrap">lessons completed · {completionPct}%</span>
                          </>
                        )}
                      </span>
                    </div>
                    <div className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground font-medium shrink-0">
                      <Clock className="w-3.5 h-3.5" />
                      {formatWatchTime(student.total_watch_seconds)}
                    </div>
                  </div>
                </AccordionTrigger>
              </div>
              {student.is_student && (
                <Link
                  href={linkWithBack(backEntry.student(student.user_id, classId), self, trail)}
                  className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:size-9"
                >
                  <ArrowUpRight className="h-4 w-4" />
                  <span className="sr-only">View full student profile</span>
                </Link>
              )}
            </div>
            <AccordionContent className="p-0">
              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[36rem] text-sm">
                <thead>
                  <tr className="border-y border-border bg-muted/20 text-left text-xs md:text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                    <th className="px-5 py-2">Lesson</th>
                    <th className="px-5 py-2">Status</th>
                    <th className="px-5 py-2 text-right">Watch Time</th>
                    <th className="px-5 py-2 text-right">Last Position</th>
                  </tr>
                </thead>
                <tbody>
                  {student.lessons.map((lesson) => (
                    <tr
                      key={lesson.video_id}
                      className={cn(
                        "border-b border-border/50 last:border-0",
                        lesson.status === "no_access" && "opacity-50",
                      )}
                    >
                      <td className="px-5 py-2.5 font-medium">
                        <Link
                          href={linkWithBack(backEntry.viewers(classId, lesson.video_id), self, trail)}
                          className="hover:text-primary hover:underline underline-offset-2"
                        >
                          {lesson.title}
                        </Link>
                      </td>
                      <td className="px-5 py-2.5">
                        <LessonStatusLabel status={lesson.status} />
                      </td>
                      <td className="px-5 py-2.5 text-right tabular-nums text-muted-foreground">
                        {lesson.watch_seconds > 0 ? formatWatchTime(lesson.watch_seconds) : "—"}
                      </td>
                      <td className="px-5 py-2.5 text-right tabular-nums text-muted-foreground">
                        {lesson.last_position_seconds > 0 ? formatWatchTime(lesson.last_position_seconds) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
                </table>
              </div>
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}
