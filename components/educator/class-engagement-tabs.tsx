"use client";

import { useState, type ReactNode } from "react";
import { PlayCircle, Users } from "lucide-react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export type EngagementView = "lessons" | "students";

/**
 * The two lenses of class statistics — "By lesson" (who watched each lesson) and "By student" (what
 * each student watched). Both panes are server-rendered and passed in as ReactNode props (the
 * sanctioned RSC-into-client pattern), so switching is instant with no refetch. The choice is mirrored
 * into `?view=` via history.replaceState (no server round-trip), so reload and browser-back return to
 * the lens the educator was using.
 */
export function ClassEngagementTabs({
  initialView,
  lessonCount,
  studentCount,
  lessons,
  students,
}: {
  initialView: EngagementView;
  lessonCount: number;
  studentCount: number;
  lessons: ReactNode;
  students: ReactNode;
}) {
  const [view, setView] = useState<EngagementView>(initialView);

  const changeView = (next: string) => {
    const value: EngagementView = next === "students" ? "students" : "lessons";
    setView(value);
    const url = new URL(window.location.href);
    if (value === "lessons") url.searchParams.delete("view");
    else url.searchParams.set("view", value);
    window.history.replaceState(window.history.state, "", url);
  };

  return (
    <Tabs value={view} onValueChange={changeView} className="w-full gap-4">
      <TabsList className="w-full sm:w-fit">
        <TabsTrigger value="lessons" className="px-3">
          <PlayCircle className="hidden h-4 w-4 sm:block" aria-hidden />
          By lesson
          <span className="tabular-nums text-xs text-muted-foreground">{lessonCount}</span>
        </TabsTrigger>
        <TabsTrigger value="students" className="px-3">
          <Users className="hidden h-4 w-4 sm:block" aria-hidden />
          By student
          <span className="tabular-nums text-xs text-muted-foreground">{studentCount}</span>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="lessons">{lessons}</TabsContent>
      <TabsContent value="students">{students}</TabsContent>
    </Tabs>
  );
}
