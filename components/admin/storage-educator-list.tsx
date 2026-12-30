import Link from "next/link";

import { Card } from "@/components/ui/card";
import { getStorageByEducator, type EducatorStorageRow, type VideoTally } from "@/lib/queries/storage-usage";
import { formatStorageMinutes, formatWatchTotal } from "@/lib/utils/format";

function videoLabel(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "video" : "videos"}`;
}

function Tally({ label, tally }: { label: string; tally: VideoTally }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-semibold">
        {formatStorageMinutes(tally.seconds / 60)}{" "}
        <span className="font-normal text-muted-foreground">({videoLabel(tally.count)})</span>
      </dd>
    </div>
  );
}

function EducatorRow({ row }: { row: EducatorStorageRow }) {
  const uncounted = [
    row.pendingCount > 0 ? `${videoLabel(row.pendingCount)} uploading or processing` : null,
    row.failedCount > 0 ? `${videoLabel(row.failedCount)} failed` : null,
    row.noLengthCount > 0 ? `${videoLabel(row.noLengthCount)} with no length recorded` : null,
  ].filter((part): part is string => part !== null);

  return (
    <li className="space-y-3 p-4 sm:px-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4">
        <Link
          href={`/admin/educators/${row.ownerId}`}
          className="min-w-0 break-words font-semibold underline-offset-2 hover:underline"
        >
          {row.name ?? "Name unavailable"}
        </Link>
        <div className="shrink-0 text-sm">
          <span className="font-bold">{formatStorageMinutes(row.totalSeconds / 60)}</span>{" "}
          <span className="text-muted-foreground">
            {row.totalSeconds >= 3600 ? `(${formatWatchTotal(row.totalSeconds)}) · ` : "· "}
            {videoLabel(row.videoCount)}
          </span>
        </div>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        <Tally label="In a class" tally={row.inClass} />
        <Tally label="Not in any class" tally={row.notInClass} />
      </dl>
      {uncounted.length > 0 ? (
        <p className="text-xs text-muted-foreground">Not counted in the minutes: {uncounted.join(", ")}.</p>
      ) : null}
    </li>
  );
}

/** Every educator with videos, highest first, from VOETutor's records. A failed read says so. */
export async function StorageEducatorList() {
  const rows = await getStorageByEducator().catch(() => null);

  return (
    <Card className="gap-0 overflow-hidden border-border bg-card py-0 shadow-sm">
      <div className="border-b border-border p-4 sm:p-5">
        <h2 className="text-lg font-bold">Usage by educator</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          From VOETutor&apos;s records, so the total won&apos;t match Cloudflare exactly. The Cloudflare figure
          above is the real one.
        </p>
      </div>
      {rows === null ? (
        <p className="p-8 text-center text-sm text-muted-foreground">
          Usage by educator couldn&apos;t be loaded. Refresh the page to try again.
        </p>
      ) : rows.length === 0 ? (
        <p className="p-8 text-center text-sm text-muted-foreground">No educator has any videos yet.</p>
      ) : (
        <ul className="divide-y divide-border/50">
          {rows.map((row) => (
            <EducatorRow key={row.ownerId} row={row} />
          ))}
        </ul>
      )}
    </Card>
  );
}
