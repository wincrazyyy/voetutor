import { StorageUsageCardSkeleton } from "@/components/admin/storage-usage-card";
import { PageHeaderSkeleton } from "@/components/loading/page-skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto max-w-5xl mx-auto w-full space-y-6">
      <PageHeaderSkeleton />
      <StorageUsageCardSkeleton />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}
