"use client";

import Link from "next/link";
import { CheckCircle2, FileText, PlayCircle, Search, X } from "lucide-react";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { CurriculumItem, TopicWithChildren } from "@/lib/queries/curriculum";
import { formatBytes, formatShortDuration } from "@/lib/utils/format";

/**
 * The student-facing curriculum row + section label + search, shared by the class page rail
 * (`curriculum-accordion`) and the lesson page's Course sidebar (`lesson-player-client`) so the two
 * surfaces render lessons identically. Styled after the educator board (icon · title · chip) but the
 * title WRAPS instead of truncating — both surfaces are narrow and long lesson titles must stay readable.
 *
 * `playlist` mode (the lesson sidebar): a progress circle instead of the play icon, a left-edge accent
 * on the `active` lesson, and muted non-active titles — the "what am I watching" idiom.
 */
interface CurriculumItemRowProps {
  item: CurriculumItem;
  classId: string;
  playlist?: boolean;
  active?: boolean;
  /** Overrides the item's stored completion (the lesson page's optimistic local state). */
  completed?: boolean;
}

const ROW =
  "group flex items-start gap-3 px-4 py-3 border-b border-border/50 last:border-0 transition-colors hover:bg-muted/50";
const CHIP =
  "mt-px shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-xs text-muted-foreground sm:text-[10px]";

export function CurriculumItemRow({ item, classId, playlist = false, active = false, completed }: CurriculumItemRowProps) {
  const edge = playlist ? (active ? "border-l-4 border-l-primary bg-primary/5" : "border-l-4 border-l-transparent") : "";

  if (item.kind === "video") {
    const done = completed ?? item.is_completed;
    return (
      <Link href={`/lesson/${item.id}?from=${classId}`} className={cn(ROW, edge)} aria-current={active ? "page" : undefined}>
        {done ? (
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        ) : playlist ? (
          <span
            className={cn("mt-0.5 h-4 w-4 shrink-0 rounded-full border-2", active ? "border-primary" : "border-muted-foreground/30")}
            aria-hidden="true"
          />
        ) : (
          <PlayCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
        )}
        <span
          className={cn(
            "min-w-0 flex-1 break-words text-sm font-medium leading-snug transition-colors group-hover:text-primary",
            playlist ? (active ? "font-semibold text-foreground" : "text-muted-foreground") : done ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {item.title}
        </span>
        <span className={CHIP}>{formatShortDuration(item.duration)}</span>
      </Link>
    );
  }

  return (
    <a href={`/api/resources/${item.id}/download`} target="_blank" rel="noopener noreferrer" className={cn(ROW, edge)}>
      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary" />
      <span className="min-w-0 flex-1 break-words text-sm font-medium leading-snug text-muted-foreground transition-colors group-hover:text-foreground">
        {item.title}
      </span>
      <span className={CHIP}>{formatBytes(item.size_bytes)}</span>
    </a>
  );
}

export function CurriculumSectionLabel({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "primary" }) {
  return (
    <div
      className={cn(
        "break-words border-b border-border/50 px-4 py-2.5 text-xs font-bold uppercase tracking-widest sm:text-[10px]",
        tone === "primary" ? "bg-primary/5 text-primary" : "bg-muted/20 text-muted-foreground",
      )}
    >
      {children}
    </div>
  );
}

export function CurriculumSearchInput({
  value,
  onChange,
  placeholder = "Search lessons and notes…",
  label = "Search lessons and notes",
  id,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  label?: string;
  /** Lets an external <Label htmlFor> point at the input. */
  id?: string;
}) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        id={id}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="bg-card pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
      />
      {value.trim().length > 0 && (
        <button
          type="button"
          onClick={() => onChange("")}
          aria-label="Clear search"
          className="absolute right-1 top-1/2 flex size-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

export interface CurriculumSearchGroup {
  key: string;
  label: string;
  items: CurriculumItem[];
}

/** Case-insensitive match over item titles; a hit on a topic or subtopic title includes that node's items. */
export function searchCurriculum(curriculum: TopicWithChildren[], query: string): CurriculumSearchGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hit = (s: string) => s.toLowerCase().includes(q);
  const groups: CurriculumSearchGroup[] = [];
  for (const topic of curriculum) {
    const topicHit = hit(topic.title);
    const topicItems = topic.items.filter((i) => topicHit || hit(i.title));
    if (topicItems.length > 0) groups.push({ key: topic.id, label: topic.title, items: topicItems });
    for (const sub of topic.subtopics) {
      const subHit = topicHit || hit(sub.title);
      const subItems = sub.items.filter((i) => subHit || hit(i.title));
      if (subItems.length > 0) groups.push({ key: sub.id, label: `${topic.title} › ${sub.title}`, items: subItems });
    }
  }
  return groups;
}

export function countSearchResults(groups: CurriculumSearchGroup[]): number {
  return groups.reduce((n, g) => n + g.items.length, 0);
}

interface CurriculumSearchResultsProps {
  groups: CurriculumSearchGroup[];
  classId: string;
  playlist?: boolean;
  activeLessonId?: string | null;
  /** The lesson page's optimistic completion for the active lesson. */
  activeCompleted?: boolean;
}

/** Grouped result rows (no outer card — the caller decides the frame). Renders nothing for zero results. */
export function CurriculumSearchResults({ groups, classId, playlist = false, activeLessonId = null, activeCompleted }: CurriculumSearchResultsProps) {
  if (groups.length === 0) return null;
  return (
    <>
      {groups.map((group) => (
        <div key={group.key}>
          <CurriculumSectionLabel>{group.label}</CurriculumSectionLabel>
          {group.items.map((item) => {
            const active = playlist && item.kind === "video" && item.id === activeLessonId;
            return (
              <CurriculumItemRow
                key={item.placement_id}
                item={item}
                classId={classId}
                playlist={playlist}
                active={active}
                completed={active ? activeCompleted : undefined}
              />
            );
          })}
        </div>
      ))}
    </>
  );
}
