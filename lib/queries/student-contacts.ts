import { createClient } from "@/lib/supabase/server";
import { selectAllPages } from "@/lib/supabase/paginate";

/**
 * WhatsApp number per enrolled student of one class, via the get_class_student_contacts SECURITY
 * DEFINER RPC (class educator or admin only — the RPC RAISEs otherwise; numbers only, never email or
 * other fields). Degrades to an empty map on error, which simply hides the reminder buttons.
 */
export async function getClassStudentWhatsApp(classId: string): Promise<Map<string, string>> {
  const supabase = await createClient();
  try {
    const rows = await selectAllPages<{ student_id: string; whatsapp_number: string }>((from, to) =>
      supabase
        .rpc("get_class_student_contacts", { p_class_id: classId })
        .order("student_id", { ascending: true })
        .range(from, to),
    );
    return new Map(rows.map((r) => [r.student_id, r.whatsapp_number]));
  } catch {
    return new Map();
  }
}
