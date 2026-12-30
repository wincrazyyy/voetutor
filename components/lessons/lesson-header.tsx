import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

/**
 * The lesson page's header bar and body slot. The page renders this rather than the layout, because
 * layouts never receive `searchParams` and the header must match the class picked from `?from=`.
 */
export function LessonShell({ header, children }: { header: ReactNode; children: ReactNode }) {
  return (
    <>
      {/* z-50 only from lg: below it the nav drawer (z-50) and its backdrop (z-40) overlay this
          header, and as a flex item its z-index applies — an unscoped z-50 would paint the header
          over the open drawer, since it sits later in DOM order than the sidebar. */}
      <header className="flex h-16 border-b items-center justify-between px-4 md:px-6 shrink-0 bg-card lg:z-50">
        {header}
      </header>

      <div className="flex-1 xl:overflow-hidden">{children}</div>
    </>
  );
}

function BackButton({ href, label, ariaLabel }: { href: string; label: string; ariaLabel: string }) {
  return (
    <Link href={href} className="shrink-0">
      <Button
        variant="ghost"
        size="sm"
        aria-label={ariaLabel}
        className="gap-2 text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="w-4 h-4" />
        <span className="hidden sm:inline">{label}</span>
      </Button>
    </Link>
  );
}

/** Header for a lesson opened inside a class. Every value comes from the class the page validated. */
export function LessonHeader({
  classId,
  classCode,
  topicTitle,
  subtopicTitle,
}: {
  classId: string;
  classCode: string | null;
  topicTitle: string | null;
  subtopicTitle: string | null;
}) {
  return (
    <>
      <div className="flex items-center gap-4 overflow-hidden">
        <BackButton href={`/class/${classId}`} label="Back to Curriculum" ariaLabel="Back to curriculum" />
        {topicTitle && (
          <>
            <div className="h-4 w-px bg-border hidden md:block shrink-0"></div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs sm:text-[10px] uppercase tracking-widest font-bold text-primary leading-none mb-1 truncate">
                {topicTitle}
              </span>
              {subtopicTitle && <h1 className="text-sm font-bold truncate">{subtopicTitle}</h1>}
            </div>
          </>
        )}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {classCode && (
          <Badge variant="outline" className="hidden sm:flex border-primary/20 text-primary bg-primary/5">
            {classCode}
          </Badge>
        )}
      </div>
    </>
  );
}

/** Header for the owner/admin preview of a video that no class resolves for. */
export function LessonPreviewHeader() {
  return (
    <div className="flex items-center gap-4 overflow-hidden">
      <BackButton href="/library" label="Back to Content Library" ariaLabel="Back to Content Library" />
    </div>
  );
}

export function LessonHeaderFallback() {
  return (
    <div className="flex items-center gap-4 overflow-hidden">
      <BackButton href="/dashboard" label="Back to Curriculum" ariaLabel="Back to curriculum" />
      <div className="h-4 w-px bg-border hidden md:block shrink-0"></div>
      <div className="flex flex-col min-w-0 gap-1.5">
        <div className="h-2.5 w-20 rounded bg-muted/60 animate-pulse" />
        <div className="h-3.5 w-36 rounded bg-muted/60 animate-pulse" />
      </div>
    </div>
  );
}
