import { Clock } from "lucide-react";

import { LessonVideoFrame } from "@/components/lessons/lesson-video-frame";
import type { Video } from "@/lib/types/database";
import { formatShortDuration } from "@/lib/utils/format";

/**
 * The owner/admin preview of a library video with no class behind it: just the player and its details.
 * Deliberately no progress hook, so watching a preview never writes to user_video_progress.
 */
export function UnplacedVideoPreview({
  video,
  signedToken,
  customerCode,
}: {
  video: Video;
  signedToken: string | null;
  customerCode: string;
}) {
  return (
    <div className="flex flex-col p-4 md:p-6 lg:p-8 xl:h-full xl:overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl">
        <LessonVideoFrame video={video} signedToken={signedToken} customerCode={customerCode} />
        <h1 className="mt-6 text-xl font-bold break-words">{video.title}</h1>
        <div className="mt-2 flex items-center gap-2 text-sm font-medium text-muted-foreground">
          <Clock className="w-4 h-4" />
          {formatShortDuration(video.duration)}
        </div>
        <p className="mt-4 text-sm leading-relaxed text-muted-foreground whitespace-pre-line break-words">
          {video.description ?? "No description provided for this video yet."}
        </p>
      </div>
    </div>
  );
}
