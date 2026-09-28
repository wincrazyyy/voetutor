import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PlayCircle, BookOpen, Clock } from "lucide-react";
import type { DashboardStats } from "@/lib/queries/progress";
import { watchTotalParts, formatWatchTotal } from "@/lib/utils/format";

interface StatCardsProps {
  stats: DashboardStats;
}

function formatDelta(seconds: number): string {
  if (Math.abs(seconds) < 60) return "About the same as last week";
  const sign = seconds > 0 ? "+" : "−";
  return `${sign}${formatWatchTotal(Math.abs(seconds))} from last week`;
}

export function StatCards({ stats }: StatCardsProps) {
  const weeklyWatch = watchTotalParts(stats.weekly_watch_seconds);
  return (
    <div className="grid gap-6 md:grid-cols-3">
      <Card className="shadow-sm border-border bg-card">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-bold text-muted-foreground uppercase tracking-wider md:min-h-[2.5rem] xl:min-h-0">
            Videos Watched
          </CardTitle>
          <PlayCircle className="w-5 h-5 text-primary shrink-0" />
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-black text-foreground">
            {stats.videos_watched}
            {stats.videos_total > 0 && (
              <span className="text-lg text-muted-foreground font-medium"> / {stats.videos_total}</span>
            )}
          </div>
          <p className="text-sm text-muted-foreground mt-1">
            {stats.videos_total === 0 ? "No videos available yet" : "Across all enrolled classes"}
          </p>
        </CardContent>
      </Card>

      <Card className="shadow-sm border-border bg-card">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-bold text-muted-foreground uppercase tracking-wider md:min-h-[2.5rem] xl:min-h-0">
            Question Bank
          </CardTitle>
          <BookOpen className="w-5 h-5 text-primary shrink-0" />
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-black text-foreground">—</div>
          <p className="text-sm text-muted-foreground mt-1">Coming soon</p>
        </CardContent>
      </Card>

      <Card className="shadow-sm border-border bg-card">
        <CardHeader className="flex flex-row items-center justify-between pb-2">
          <CardTitle className="text-sm font-bold text-muted-foreground uppercase tracking-wider md:min-h-[2.5rem] xl:min-h-0">
            Study Time (This Week)
          </CardTitle>
          <Clock className="w-5 h-5 text-primary shrink-0" />
        </CardHeader>
        <CardContent>
          <div className="text-3xl font-black text-foreground">
            {weeklyWatch.value}
            <span className="text-lg text-muted-foreground font-medium"> {weeklyWatch.unit}</span>
          </div>
          <p className={`text-sm font-medium mt-1 ${stats.weekly_delta_seconds >= 0 ? "text-emerald-500" : "text-muted-foreground"}`}>
            {formatDelta(stats.weekly_delta_seconds)}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
