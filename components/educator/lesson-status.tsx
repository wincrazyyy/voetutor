import { CheckCircle2, CircleDashed, EyeOff, PlayCircle, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import type { LessonStatus } from "@/lib/queries/class-engagement";

/**
 * Shared vocabulary for a student's state on a lesson, so the "by lesson" and "by student" lenses of
 * the class statistics (and the per-lesson viewers page) can never label or colour a state differently.
 */
export const LESSON_STATUS_META: Record<
  LessonStatus,
  { label: string; icon: LucideIcon; text: string; dot: string }
> = {
  completed: { label: "Completed", icon: CheckCircle2, text: "text-primary", dot: "bg-primary" },
  in_progress: {
    label: "In progress",
    icon: PlayCircle,
    text: "text-amber-600 dark:text-amber-400",
    dot: "bg-amber-500",
  },
  not_started: {
    label: "Not started",
    icon: CircleDashed,
    text: "text-muted-foreground",
    dot: "bg-muted-foreground/40",
  },
  no_access: { label: "No access", icon: EyeOff, text: "text-muted-foreground", dot: "bg-border" },
};

export function LessonStatusLabel({ status, className }: { status: LessonStatus; className?: string }) {
  const meta = LESSON_STATUS_META[status];
  const Icon = meta.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap",
        meta.text,
        status === "completed" || status === "in_progress" ? "font-medium" : null,
        className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" />
      {meta.label}
    </span>
  );
}

/**
 * Stacked completion bar over the students who can open a lesson: completed, then in progress, on a
 * muted track that reads as "not started". Decorative — every caller prints the numbers beside it.
 */
export function EngagementBar({
  completed,
  inProgress,
  eligible,
  className,
}: {
  completed: number;
  inProgress: number;
  eligible: number;
  className?: string;
}) {
  const width = (n: number) => `${eligible === 0 ? 0 : Math.min(100, (n / eligible) * 100)}%`;
  return (
    <div aria-hidden className={cn("flex h-1.5 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className={LESSON_STATUS_META.completed.dot} style={{ width: width(completed) }} />
      <div className={LESSON_STATUS_META.in_progress.dot} style={{ width: width(inProgress) }} />
    </div>
  );
}
