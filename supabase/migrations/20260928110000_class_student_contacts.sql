CREATE OR REPLACE FUNCTION public.get_class_student_contacts(p_class_id UUID)
RETURNS TABLE (student_id UUID, whatsapp_number TEXT) AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to view student contacts.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may view student contacts.';
    END IF;

    RETURN QUERY
    SELECT p.id, sp.whatsapp_number
    FROM public.class_enrollments ce
    JOIN public.profiles p ON p.id = ce.user_id
    JOIN public.student_profiles sp ON sp.student_id = p.id
    WHERE ce.class_id = p_class_id
      AND p.role = 'student'::public.user_role
      AND sp.whatsapp_number IS NOT NULL
      AND BTRIM(sp.whatsapp_number) <> '';
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_class_student_contacts(UUID) IS 'Batch educator/admin read of the WhatsApp numbers of the students CURRENTLY enrolled in one class — backs the per-student WhatsApp reminder buttons on the lesson viewers page. Same boundary as get_class_student_detail (which already shows one student''s number to that class''s educator), just in one read: the caller must be an admin OR the educator of p_class_id (a true EXCEPTION otherwise), and only enrolled role=student accounts with a non-blank number are returned. Returns the number only — never email, school or any other field; base-table RLS on student_profiles stays self-or-admin. SECURITY DEFINER, empty search_path, fully-qualified references.';

REVOKE EXECUTE ON FUNCTION public.get_class_student_contacts(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_class_student_contacts(UUID) TO authenticated;
