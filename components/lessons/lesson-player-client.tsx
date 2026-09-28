"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  MessageSquare,
  CheckCircle2,
  FolderTree,
  Clock,
  Lock,
  AlertTriangle,
  Users,
} from "lucide-react";
import {
  CurriculumItemRow,
  CurriculumSearchInput,
  CurriculumSearchResults,
  CurriculumSectionLabel,
  countSearchResults,
  searchCurriculum,
} from "@/components/classes/curriculum-item-row";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Stream, type StreamPlayerApi } from "@cloudflare/stream-react";
import { useVideoProgress } from "@/components/lessons/use-video-progress";
import { ForumLessonQA } from "@/components/forum/forum-lesson-qa";
import type { TopicWithChildren } from "@/lib/queries/curriculum";
import type { ForumPostListItem, ForumReplyWithAuthor } from "@/lib/queries/forum";
import type { Video } from "@/lib/types/database";
import { formatShortDuration } from "@/lib/utils/format";

type QAThread = ForumPostListItem & { replies: ForumReplyWithAuthor[] };

interface LessonPlayerClientProps {
  lessonId: string;
  video: Video;
  curriculum: TopicWithChildren[];
  activeTopic: TopicWithChildren | null;
  classId: string;
  qaThreads: QAThread[];
  signedToken: string | null;
  customerCode: string;
  startSeconds: number;
  initialWatchSeconds: number;
  initialCompleted: boolean;
  userId: string;
  classEducatorId: string | null;
  /** The class-educator/admin link to this lesson's viewers page; null for students. */
  viewersHref: string | null;
}

export function LessonPlayerClient({
  lessonId,
  video,
  curriculum,
  activeTopic,
  classId,
  qaThreads,
  signedToken,
  customerCode,
  startSeconds,
  initialWatchSeconds,
  initialCompleted,
  userId,
  classEducatorId,
  viewersHref,
}: LessonPlayerClientProps) {
  const flatVideos = curriculum.flatMap((topic) => [
    ...topic.videos.map((v) => v.id),
    ...topic.subtopics.flatMap((sub) => sub.videos.map((v) => v.id)),
  ]);
  const currentIndex = flatVideos.findIndex((id) => id === lessonId);
  const previousVideo = currentIndex > 0 ? flatVideos[currentIndex - 1] : null;
  const nextVideo = currentIndex !== -1 && currentIndex < flatVideos.length - 1 ? flatVideos[currentIndex + 1] : null;

  const streamRef = useRef<StreamPlayerApi | undefined>(undefined);
  const [playerReady, setPlayerReady] = useState(false);
  const { completed, recordProgress, markComplete, handleEnded } = useVideoProgress({
    userId,
    videoId: lessonId,
    initialWatchSeconds,
    initialCompleted,
  });

  const handleTimeUpdate = () => {
    const player = streamRef.current;
    if (player) recordProgress(player.currentTime, player.duration);
  };

  const isPlayable = video.status === "ready" && Boolean(signedToken);

  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const searchGroups = useMemo(() => searchCurriculum(curriculum, query), [curriculum, query]);
  const searchCount = countSearchResults(searchGroups);

  return (
    <div className="flex-1 flex flex-col xl:flex-row xl:h-full xl:overflow-hidden bg-background">
      <div className="flex-1 flex flex-col p-4 md:p-6 lg:p-8 xl:overflow-y-auto">
        <div className="w-full aspect-video bg-black rounded-2xl shadow-2xl overflow-hidden relative border-4 border-card shrink-0">
          {isPlayable ? (
            <>
              <Stream
                src={signedToken!}
                customerCode={customerCode}
                controls
                responsive={false}
                height="100%"
                width="100%"
                streamRef={streamRef}
                startTime={startSeconds}
                onTimeUpdate={handleTimeUpdate}
                onEnded={handleEnded}
                onLoadedData={() => setPlayerReady(true)}
                onCanPlay={() => setPlayerReady(true)}
                onError={() => setPlayerReady(true)}
                className="w-full h-full"
              />
              {!playerReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-black text-white pointer-events-none">
                  <Spinner className="w-14 h-14 text-primary/80" />
                  <p className="mt-4 font-medium text-sm opacity-70">Loading video…</p>
                </div>
              )}
            </>
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-t from-black/60 to-transparent text-white text-center px-6">
              {video.status === "errored" ? (
                <>
                  <AlertTriangle className="w-16 h-16 text-destructive/80" />
                  <p className="mt-4 font-medium text-lg opacity-80">This lesson failed to process</p>
                  <p className="mt-2 text-xs opacity-40">The educator will need to re-upload it.</p>
                </>
              ) : video.status === "ready" ? (
                <>
                  <Lock className="w-16 h-16 text-primary/80" />
                  <p className="mt-4 font-medium text-lg opacity-80">Video playback isn&apos;t available</p>
                  <p className="mt-2 text-xs opacity-40">Streaming is not configured yet.</p>
                </>
              ) : (
                <>
                  <Spinner className="w-16 h-16 text-primary/80" />
                  <p className="mt-4 font-medium text-lg opacity-80">Lesson is still processing</p>
                  <p className="mt-2 text-xs opacity-40">Check back in a few minutes.</p>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between mt-6 shrink-0">
          {previousVideo ? (
            <Button asChild variant="outline" className="rounded-full gap-2 group sm:min-w-[7.5rem] xl:min-w-0">
              <Link href={`/lesson/${previousVideo}?from=${classId}`} aria-label="Previous lesson">
                <ChevronLeft className="w-4 h-4 group-hover:-translate-x-1 transition-transform" />
                <span className="hidden sm:inline">Previous</span>
              </Link>
            </Button>
          ) : (
            <Button variant="outline" className="rounded-full gap-2 sm:min-w-[7.5rem] xl:min-w-0" disabled aria-label="Previous lesson">
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Previous</span>
            </Button>
          )}

          <Button
            className="rounded-full gap-2 px-6 sm:px-8 font-bold shadow-lg shadow-primary/20"
            variant={completed ? "outline" : "default"}
            onClick={markComplete}
            disabled={completed || !isPlayable}
          >
            <span className="hidden sm:inline">{completed ? "Completed" : "Mark as Complete"}</span>
            <span className="sm:hidden">{completed ? "Done" : "Complete"}</span>
            <CheckCircle2 className="w-4 h-4" />
          </Button>

          {nextVideo ? (
            <Button asChild variant="outline" className="rounded-full gap-2 group sm:min-w-[7.5rem] xl:min-w-0">
              <Link href={`/lesson/${nextVideo}?from=${classId}`} aria-label="Next lesson">
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </Link>
            </Button>
          ) : (
            <Button variant="outline" className="rounded-full gap-2 sm:min-w-[7.5rem] xl:min-w-0" disabled aria-label="Next lesson">
              <span className="hidden sm:inline">Next</span>
              <ChevronRight className="w-4 h-4" />
            </Button>
          )}
        </div>
      </div>

      <aside className="w-full border-t bg-card flex flex-col xl:h-full xl:w-[450px] xl:shrink-0 xl:border-l xl:border-t-0">
        <Tabs defaultValue="curriculum" className="w-full flex flex-col xl:h-full">
          <div className="p-4 border-b border-border bg-card shrink-0">
            <TabsList className="w-full grid grid-cols-3 bg-muted/50 p-1">
              <TabsTrigger value="curriculum" className="text-xs">
                <FolderTree className="w-3.5 h-3.5 mr-1.5 hidden sm:block" /> Course
              </TabsTrigger>
              <TabsTrigger value="overview" className="text-xs">
                <FileText className="w-3.5 h-3.5 mr-1.5 hidden sm:block" /> Info
              </TabsTrigger>
              <TabsTrigger value="discussion" className="text-xs">
                <MessageSquare className="w-3.5 h-3.5 mr-1.5 hidden sm:block" /> Q&A
              </TabsTrigger>
            </TabsList>
          </div>

          <div className="flex-1 p-0 flex flex-col relative xl:overflow-y-auto">
            <TabsContent value="curriculum" className="m-0 border-none outline-none">
              <div className="border-b bg-card z-20 backdrop-blur-md xl:sticky xl:top-0">
                <h2 className="px-4 pt-4 pb-2 text-sm font-bold break-words">{activeTopic?.title ?? "Course Content"}</h2>
                <div className="px-4 pb-3">
                  <CurriculumSearchInput value={query} onChange={setQuery} />
                </div>
              </div>

              {searching ? (
                <div className="flex flex-col">
                  <p className="border-b border-border/50 px-4 py-2 text-xs font-medium text-muted-foreground" aria-live="polite">
                    {searchCount === 0
                      ? "No lessons or notes match your search."
                      : `${searchCount} ${searchCount === 1 ? "result" : "results"} across the class`}
                  </p>
                  <CurriculumSearchResults
                    groups={searchGroups}
                    classId={classId}
                    playlist
                    activeLessonId={lessonId}
                    activeCompleted={completed}
                  />
                </div>
              ) : (
                <div className="flex flex-col">
                  {activeTopic && activeTopic.items.length > 0 && (
                    <div>
                      <CurriculumSectionLabel tone="primary">Topic materials</CurriculumSectionLabel>
                      {activeTopic.items.map((item) => {
                        const isActive = item.kind === "video" && item.id === lessonId;
                        return (
                          <CurriculumItemRow
                            key={item.placement_id}
                            item={item}
                            classId={classId}
                            playlist
                            active={isActive}
                            completed={isActive ? completed : undefined}
                          />
                        );
                      })}
                    </div>
                  )}

                  {activeTopic?.subtopics.map((subtopic) => (
                    <div key={subtopic.id}>
                      <CurriculumSectionLabel>{subtopic.title}</CurriculumSectionLabel>
                      {subtopic.items.length > 0 ? (
                        subtopic.items.map((item) => {
                          const isActive = item.kind === "video" && item.id === lessonId;
                          return (
                            <CurriculumItemRow
                              key={item.placement_id}
                              item={item}
                              classId={classId}
                              playlist
                              active={isActive}
                              completed={isActive ? completed : undefined}
                            />
                          );
                        })
                      ) : (
                        <div className="border-b border-border/50 px-4 py-3 text-xs italic text-muted-foreground">No content yet.</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>

            <TabsContent value="overview" className="m-0 p-6 space-y-4 outline-none">
              <h3 className="text-xl font-bold break-words">{video.title}</h3>
              <div className="flex items-center gap-2 text-sm text-muted-foreground font-medium mb-4">
                <Clock className="w-4 h-4" />
                {formatShortDuration(video.duration)}
              </div>
              <p className="text-muted-foreground leading-relaxed text-sm whitespace-pre-line break-words">
                {video.description ?? "No description provided for this lesson yet."}
              </p>
              {viewersHref && (
                <div className="rounded-lg border border-border bg-muted/20 p-4">
                  <p className="text-sm font-semibold">Educator view</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    See which students have completed this lesson, who stopped partway, and who hasn&apos;t started.
                  </p>
                  <Button asChild variant="outline" size="sm" className="mt-3 gap-2">
                    <Link href={viewersHref}>
                      <Users className="h-4 w-4" />
                      See who watched
                    </Link>
                  </Button>
                </div>
              )}
            </TabsContent>

            <TabsContent value="discussion" className="m-0 flex flex-col xl:h-full outline-none">
              <ForumLessonQA classId={classId} lessonId={lessonId} threads={qaThreads} classEducatorId={classEducatorId} currentUserId={userId} />
            </TabsContent>
          </div>
        </Tabs>
      </aside>
    </div>
  );
}
