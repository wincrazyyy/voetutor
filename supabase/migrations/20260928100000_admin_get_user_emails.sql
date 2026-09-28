CREATE OR REPLACE FUNCTION public.admin_get_user_emails(p_user_ids UUID[])
RETURNS TABLE (user_id UUID, email TEXT) AS $$
BEGIN
    IF NOT (SELECT internal.is_admin()) THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can read account email addresses.';
    END IF;

    RETURN QUERY
    SELECT u.id, u.email::TEXT
    FROM auth.users u
    WHERE u.id = ANY(p_user_ids);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.admin_get_user_emails(UUID[]) IS 'Admin-only read of sign-in email addresses from auth.users (which no app role can SELECT) for the given account ids — backs the email shown on the admin Students console and the Manage Student page. RAISEs for any non-admin caller, so the function body, not the grant, is the boundary. Deliberately admin-only: educators never receive student emails (the get_class_student_detail / educator_enroll_student_by_email no-oracle design). SECURITY DEFINER, empty search_path, fully-qualified references.';

REVOKE EXECUTE ON FUNCTION public.admin_get_user_emails(UUID[]) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.admin_get_user_emails(UUID[]) TO authenticated;
