"use client";

import { useState, type RefObject } from "react";
import { AlertTriangle, Lock } from "lucide-react";
import { Stream, type StreamPlayerApi } from "@cloudflare/stream-react";

import { Spinner } from "@/components/ui/spinner";
import type { Video } from "@/lib/types/database";

export function isVideoPlayable(video: Video, signedToken: string | null): boolean {
  return video.status === "ready" && Boolean(signedToken);
}

interface LessonVideoFrameProps {
  video: Video;
  signedToken: string | null;
  customerCode: string;
  startSeconds?: number;
  streamRef?: RefObject<StreamPlayerApi | undefined>;
  onTimeUpdate?: () => void;
  onEnded?: () => void;
}

/** The player box and its loading / processing / failed states. It records nothing by itself. */
export function LessonVideoFrame({
  video,
  signedToken,
  customerCode,
  startSeconds,
  streamRef,
  onTimeUpdate,
  onEnded,
}: LessonVideoFrameProps) {
  const [playerReady, setPlayerReady] = useState(false);
  const isPlayable = isVideoPlayable(video, signedToken);

  return (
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
            onTimeUpdate={onTimeUpdate}
            onEnded={onEnded}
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
  );
}
