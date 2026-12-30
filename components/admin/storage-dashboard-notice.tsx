import Link from "next/link";

import { StorageWarning } from "@/components/admin/storage-warning";
import { storageCapacity } from "@/lib/config/storage";
import { getSiteStorageUsage } from "@/lib/queries/storage-usage";

/**
 * Storage warning for an admin's own dashboard, so it is seen without opening Admin Hub. Renders nothing
 * while the level is ok, when Cloudflare gives no usable figures, or for a non-admin. The level, not the
 * percentage, decides: too little left for one upload warns here even below the first threshold.
 */
export async function StorageDashboardNotice() {
  const result = await getSiteStorageUsage();
  if (result.status !== "ok") return null;

  const { usedMinutes, limitMinutes } = result.usage;
  const capacity = storageCapacity(usedMinutes, limitMinutes);
  if (!capacity || capacity.level === "ok") return null;

  return (
    <StorageWarning capacity={capacity} className="mb-6">
      <Link href="/admin/storage" className="inline-block font-medium underline underline-offset-2">
        View video storage
      </Link>
    </StorageWarning>
  );
}
