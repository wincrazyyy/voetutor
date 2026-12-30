import Link from "next/link";
import { ArrowRight, HardDrive } from "lucide-react";

import { StorageWarning } from "@/components/admin/storage-warning";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { storageCapacity } from "@/lib/config/storage";
import { getSiteStorageUsage } from "@/lib/queries/storage-usage";
import { cn } from "@/lib/utils";
import { formatStorageMinutes } from "@/lib/utils/format";

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-bold">{value}</dd>
    </div>
  );
}

/**
 * Site-wide video storage as Cloudflare reports it. Admin pages only: the query re-checks the role and
 * this renders nothing for anyone else. A failed read says so and never shows a zero.
 */
export async function StorageUsageCard({ showDetailsLink = false }: { showDetailsLink?: boolean }) {
  const result = await getSiteStorageUsage();
  if (result.status === "forbidden") return null;

  const usage = result.status === "ok" ? result.usage : null;
  const capacity = usage ? storageCapacity(usage.usedMinutes, usage.limitMinutes) : null;
  const videoCount =
    usage === null || usage.videoCount === null ? "Unavailable" : usage.videoCount.toLocaleString("en-US");

  return (
    <Card className="gap-5 border-border bg-card p-6 shadow-sm">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold uppercase tracking-wider text-muted-foreground">Video storage</h2>
        <HardDrive className="h-5 w-5 shrink-0 text-primary" aria-hidden />
      </div>

      {usage === null ? (
        <p className="text-sm text-muted-foreground">
          Storage figures are unavailable right now. Refresh the page to try again.
        </p>
      ) : capacity === null ? (
        <>
          <dl className="grid grid-cols-2 gap-4">
            <Figure label="Used" value={formatStorageMinutes(Math.ceil(usage.usedMinutes))} />
            <Figure label="Videos" value={videoCount} />
          </dl>
          <p className="text-sm text-muted-foreground">
            The storage limit is unavailable, so the amount left can&apos;t be shown.
          </p>
        </>
      ) : (
        <>
          <StorageWarning capacity={capacity} />
          <div>
            <div className="text-3xl font-black">{capacity.percentUsed.toLocaleString("en-US")}% used</div>
            <Progress
              value={Math.min(100, capacity.percentUsed)}
              aria-label="Video storage used"
              className={cn(
                "mt-3",
                capacity.level === "critical" && "bg-destructive/20 [&>div]:bg-destructive",
                capacity.level === "warning" && "bg-gold/20 [&>div]:bg-gold",
              )}
            />
          </div>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Figure label="Used" value={formatStorageMinutes(capacity.usedMinutes)} />
            <Figure label="Limit" value={formatStorageMinutes(capacity.limitMinutes)} />
            <Figure label="Left" value={formatStorageMinutes(capacity.leftMinutes)} />
            <Figure label="Videos" value={videoCount} />
          </dl>
        </>
      )}

      {showDetailsLink ? (
        <Button variant="outline" asChild className="group w-full justify-between">
          <Link href="/admin/storage">
            View usage by educator
            <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
          </Link>
        </Button>
      ) : null}
    </Card>
  );
}

export function StorageUsageCardSkeleton() {
  return <Skeleton className="h-64 w-full rounded-xl" />;
}
