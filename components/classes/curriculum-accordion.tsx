"use client";

import { useMemo, useState } from "react";
import { Clock, FolderTree } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { cn } from "@/lib/utils";
import type { TopicWithChildren } from "@/lib/queries/curriculum";
import { formatShortDuration } from "@/lib/utils/format";
import {
  CurriculumItemRow,
  CurriculumSearchInput,
  CurriculumSearchResults,
  CurriculumSectionLabel,
  countSearchResults,
  searchCurriculum,
} from "@/components/classes/curriculum-item-row";

interface CurriculumAccordionProps {
  curriculum: TopicWithChildren[];
  classId: string;
}

/**
 * The student class page's curriculum rail: a search bar over the whole class (results grouped by
 * topic › subtopic) above a multi-open accordion styled after the educator board. Rows come from the
 * shared `curriculum-item-row` module, the same one the lesson page's Course sidebar uses.
 */
export function CurriculumAccordion({ curriculum, classId }: CurriculumAccordionProps) {
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const results = useMemo(() => searchCurriculum(curriculum, query), [curriculum, query]);
  const resultCount = countSearchResults(results);

  if (curriculum.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <h2 className="text-2xl font-bold">Curriculum</h2>
        <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground">
          No topics available yet. Your educator is preparing the curriculum.
        </div>
      </div>
    );
  }

  const activeTopic = curriculum.find((t) => t.status === "active");
  const defaultOpen = [activeTopic?.id ?? curriculum[0].id];

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-2xl font-bold">Curriculum</h2>

      <CurriculumSearchInput value={query} onChange={setQuery} />

      {searching ? (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-medium text-muted-foreground" aria-live="polite">
            {resultCount === 0
              ? "No lessons or notes match your search."
              : `${resultCount} ${resultCount === 1 ? "result" : "results"}`}
          </p>
          {resultCount > 0 && (
            <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
              <CurriculumSearchResults groups={results} classId={classId} />
            </div>
          )}
        </div>
      ) : (
        <Accordion type="multiple" defaultValue={defaultOpen} className="flex w-full flex-col gap-3">
          {curriculum.map((topic) => {
            const totalVideos = topic.total_videos;
            const hasTopicMaterials = topic.items.length > 0;

            return (
              <AccordionItem
                key={topic.id}
                value={topic.id}
                className="overflow-hidden rounded-xl border border-border bg-card shadow-sm"
              >
                <AccordionTrigger className="bg-muted/10 p-4 text-left transition-colors hover:bg-muted/40 hover:no-underline sm:p-5 [&[data-state=open]]:bg-muted/40">
                  <div className="flex min-w-0 flex-col gap-2 pr-2">
                    <h3 className="min-w-0 break-words text-base font-bold leading-tight">{topic.title}</h3>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs font-medium text-muted-foreground">
                      {topic.total_duration && (
                        <span className="flex shrink-0 items-center gap-1">
                          <Clock className="h-3 w-3" /> {formatShortDuration(topic.total_duration)}
                        </span>
                      )}
                      <span className="flex shrink-0 items-center gap-1">
                        <FolderTree className="h-3 w-3" /> {topic.subtopics.length}
                      </span>
                      <span className={cn("shrink-0", topic.watched_videos === totalVideos && totalVideos > 0 && "text-primary")}>
                        {topic.watched_videos} / {totalVideos} {totalVideos === 1 ? "Video" : "Videos"}
                      </span>
                    </div>
                  </div>
                </AccordionTrigger>

                <AccordionContent className="border-t border-border p-0">
                  <div className="flex flex-col">
                    {hasTopicMaterials && (
                      <div>
                        <CurriculumSectionLabel tone="primary">Topic materials</CurriculumSectionLabel>
                        {topic.items.map((item) => (
                          <CurriculumItemRow key={item.placement_id} item={item} classId={classId} />
                        ))}
                      </div>
                    )}

                    {topic.subtopics.map((subtopic) => (
                      <div key={subtopic.id}>
                        <CurriculumSectionLabel>{subtopic.title}</CurriculumSectionLabel>
                        {subtopic.items.length > 0 ? (
                          subtopic.items.map((item) => (
                            <CurriculumItemRow key={item.placement_id} item={item} classId={classId} />
                          ))
                        ) : (
                          <div className="border-b border-border/50 px-4 py-3 text-xs italic text-muted-foreground last:border-0">
                            No content yet.
                          </div>
                        )}
                      </div>
                    ))}

                    {topic.subtopics.length === 0 && !hasTopicMaterials && (
                      <div className="px-4 py-4 text-xs italic text-muted-foreground">No subtopics yet.</div>
                    )}
                  </div>
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>
      )}
    </div>
  );
}
