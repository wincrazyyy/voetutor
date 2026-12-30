import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, HardDrive } from "lucide-react";

import { StorageEducatorList } from "@/components/admin/storage-educator-list";
import { StorageUsageCard, StorageUsageCardSkeleton } from "@/components/admin/storage-usage-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getCurrentProfile } from "@/lib/queries/profile";

export default async function AdminStoragePage() {
  const profile = await getCurrentProfile();
  if (!profile) redirect("/auth/login");
  if (profile.role !== "admin") redirect("/dashboard");

  return (
    <div className="flex-1 p-4 sm:p-6 md:p-8 overflow-y-auto max-w-5xl mx-auto w-full space-y-6">
      <div>
        <Button variant="ghost" size="sm" asChild className="-ml-2 mb-6 gap-2 text-muted-foreground hover:text-foreground">
          <Link href="/admin">
            <ArrowLeft className="h-4 w-4" />
            Admin Hub
          </Link>
        </Button>
        <h1 className="mb-2 flex min-w-0 items-center gap-3 text-2xl font-bold tracking-tight sm:text-3xl">
          <HardDrive className="h-6 w-6 shrink-0 text-primary sm:h-7 sm:w-7" />
          <span className="min-w-0 break-words">Video Storage</span>
        </h1>
        <p className="text-muted-foreground">
          Storage is measured in minutes of video, not file size. The total comes from Cloudflare, where the videos
          are stored.
        </p>
      </div>

      <Suspense fallback={<StorageUsageCardSkeleton />}>
        <StorageUsageCard />
      </Suspense>
      <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
        <StorageEducatorList />
      </Suspense>
    </div>
  );
}
