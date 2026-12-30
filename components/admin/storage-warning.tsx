import { AlertTriangle } from "lucide-react";

import { UPLOAD_RESERVATION_MINUTES, type StorageCapacity } from "@/lib/config/storage";
import { cn } from "@/lib/utils";
import { formatStorageMinutes } from "@/lib/utils/format";

function headline(capacity: StorageCapacity): string {
  if (capacity.leftMinutes === 0) return "Video storage is full.";
  if (capacity.uploadsMayFail) return "Video storage is running out.";
  if (capacity.level === "critical") return "Video storage is almost full.";
  return "Video storage is filling up.";
}

/** The storage warning, shared by the usage card and the dashboard notice. Renders nothing at level "ok". */
export function StorageWarning({
  capacity,
  className,
  children,
}: {
  capacity: StorageCapacity;
  className?: string;
  children?: React.ReactNode;
}) {
  if (capacity.level === "ok") return null;
  const critical = capacity.level === "critical";

  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-lg border p-4 text-sm",
        critical ? "border-destructive bg-destructive/10" : "border-gold/40 bg-gold/10",
        className,
      )}
    >
      <AlertTriangle
        className={cn("mt-0.5 h-5 w-5 shrink-0", critical ? "text-destructive" : "text-gold")}
        aria-hidden
      />
      <div className="min-w-0 space-y-1">
        <p className="font-bold">{headline(capacity)}</p>
        <p>
          {capacity.percentUsed.toLocaleString("en-US")}% used, {formatStorageMinutes(capacity.leftMinutes)} left.
        </p>
        {capacity.uploadsMayFail ? (
          <p>
            <span className="font-semibold">New uploads may fail.</span>{" "}
            Each upload sets aside {formatStorageMinutes(UPLOAD_RESERVATION_MINUTES)} until it finishes.
          </p>
        ) : null}
        {children}
      </div>
    </div>
  );
}
