"use server";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { requireEducatorOrAdmin, ownsClass } from "@/lib/auth/educator-class-gate";

export interface RosterActionState {
  error?: string;
}

export interface AddByEmailState {
  error?: string;
  status?: "enrolled" | "already_enrolled" | "not_found";
  studentName?: string;
}

/**
 * Kick a student from a class. Does NOT delete user_video_progress (keyed by user+video, not
 * enrollment) — the student simply loses access; re-adding restores their prior progress view.
 */
export async function removeStudentAction(
  classId: string,
  studentId: string,
): Promise<RosterActionState> {
  const gate = await requireEducatorOrAdmin();
  if ("error" in gate) return { error: gate.error };
  const { profile } = gate;

  const supabase = await createClient();
  if (!(await ownsClass(supabase, profile, classId))) {
    return { error: "You do not manage this class." };
  }

  const { error } = await supabase
    .from("class_enrollments")
    .delete()
    .eq("class_id", classId)
    .eq("user_id", studentId);
  if (error) return { error: error.message };

  revalidatePath(`/class/${classId}`);
  revalidatePath(`/class/${classId}/students`);
  revalidatePath("/", "layout");
  return {};
}

/**
 * Move a student to another of the caller's own classes, atomically. Delegates to the
 * educator_move_student SECURITY DEFINER RPC, which authorizes both classes and runs the dest INSERT +
 * source DELETE in ONE transaction — so the student is never left in both classes or in neither, and a
 * stale/forged id not enrolled in the source can't turn Move into a silent enroll (returns not_in_source).
 */
export async function moveStudentAction(
  studentId: string,
  fromClassId: string,
  toClassId: string,
): Promise<RosterActionState> {
  const gate = await requireEducatorOrAdmin();
  if ("error" in gate) return { error: gate.error };
  if (fromClassId === toClassId) return { error: "Pick a different class." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("educator_move_student", {
    p_student_id: studentId,
    p_from_class_id: fromClassId,
    p_to_class_id: toClassId,
  });
  if (error) return { error: error.message };
  if (data === "not_in_source") return { error: "That student is no longer in this class." };

  revalidatePath(`/class/${fromClassId}`);
  revalidatePath(`/class/${fromClassId}/students`);
  revalidatePath(`/class/${toClassId}`);
  revalidatePath(`/class/${toClassId}/students`);
  revalidatePath("/", "layout");
  return {};
}

export interface PlatformStudent {
  student_id: string;
  first_name: string | null;
  last_name: string | null;
  display_name: string | null;
  avatar_url: string | null;
  /** Masked email (al•••@g•••.com) — the same-name disambiguator; never the real address. */
  email_hint: string | null;
  /** "pending" = this class already invited them; "declined" = they declined in the last 30 days. */
  invite_status: "pending" | "declined" | null;
}

/**
 * The "Other students" half of Find a student: VOETutor students NOT in any of this class owner's
 * classes, by name (search_platform_students — class educator or admin; under 3 characters returns
 * nothing, at most 10 rows, name + photo + masked email only).
 */
export async function searchPlatformStudentsAction(
  classId: string,
  query: string,
): Promise<{ error?: string; students?: PlatformStudent[] }> {
  const gate = await requireEducatorOrAdmin();
  if ("error" in gate) return { error: gate.error };
  const trimmed = query.trim().slice(0, 100);
  if (trimmed.length < 3) return { students: [] };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("search_platform_students", {
    p_class_id: classId,
    p_query: trimmed,
  });
  if (error) return { error: error.message };
  return { students: (data ?? []) as PlatformStudent[] };
}

/**
 * Add a student picked in the "Find a student" directory via the educator_enroll_student_by_id RPC. The
 * RPC re-checks that the student is one of the class owner's current students (unless the caller is an
 * admin), so a forged id can never enroll a stranger. Same result shape as the email route.
 */
export async function addStudentByIdAction(
  classId: string,
  studentId: string,
  passId?: string,
): Promise<AddByEmailState> {
  const gate = await requireEducatorOrAdmin();
  if ("error" in gate) return { error: gate.error };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("educator_enroll_student_by_id", {
    p_class_id: classId,
    p_student_id: studentId,
    p_pass_id: passId || null,
  });
  if (error) return { error: error.message };

  const row = ((data ?? []) as Array<{ status: string; student_name: string | null }>)[0];
  if (!row) return { error: "Could not add the student." };

  if (row.status === "enrolled") {
    revalidatePath(`/class/${classId}`);
    revalidatePath(`/class/${classId}/students`);
    revalidatePath("/", "layout");
  }
  return {
    status: row.status as AddByEmailState["status"],
    studentName: row.student_name ?? undefined,
  };
}

/**
 * Add a student to a class by email via the educator_enroll_student_by_email RPC (the one roster step
 * RLS cannot do — email -> user id). Maps the RPC status to a friendly result for inline surfacing.
 */
export async function addStudentByEmailAction(
  classId: string,
  email: string,
  passId?: string,
): Promise<AddByEmailState> {
  const gate = await requireEducatorOrAdmin();
  if ("error" in gate) return { error: gate.error };

  const trimmed = email.trim();
  if (!trimmed) return { error: "Enter an email address." };
  if (trimmed.length > 255) return { error: "Email must be 255 characters or fewer." };

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("educator_enroll_student_by_email", {
    p_class_id: classId,
    p_email: trimmed,
    p_pass_id: passId || null,
  });
  if (error) return { error: error.message };

  const row = ((data ?? []) as Array<{ status: string; student_name: string | null }>)[0];
  if (!row) return { error: "Could not add the student." };

  if (row.status === "enrolled") {
    revalidatePath(`/class/${classId}`);
    revalidatePath(`/class/${classId}/students`);
    revalidatePath("/", "layout");
  }
  return {
    status: row.status as AddByEmailState["status"],
    studentName: row.student_name ?? undefined,
  };
}
