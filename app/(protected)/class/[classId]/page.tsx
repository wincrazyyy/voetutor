import { notFound, redirect } from "next/navigation";

import { getCurrentProfile } from "@/lib/queries/profile";
import { getClassById } from "@/lib/queries/classes";
import { StudentClassView } from "@/components/classes/student-class-view";
import { parseBackTrail, type BackParam } from "@/lib/navigation/back-trail";
import { EducatorClassManage } from "@/components/educator/educator-class-manage";

/**
 * One URL for a class; the view depends on the viewer. The owning educator (or an admin) gets the
 * management view; everyone else (enrolled students) gets the learning view. Replaces the old split
 * between /classes/[id] (student) and /educator/classes/[id] (educator).
 */
export default async function ClassPage({
  params,
  searchParams,
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ back?: BackParam }>;
}) {
  const { classId } = await params;
  const profile = await getCurrentProfile();
  if (!profile) redirect("/auth/login");

  const cls = await getClassById(classId);
  if (!cls) notFound();

  const isManager = profile.role === "admin" || cls.educator_id === profile.id;
  if (isManager) {
    if (profile.role === "educator" && !profile.is_approved) redirect("/pending");
    const { back } = await searchParams;
    return <EducatorClassManage cls={cls} userId={profile.id} trail={parseBackTrail(back)} />;
  }

  return <StudentClassView cls={cls} userId={profile.id} />;
}
