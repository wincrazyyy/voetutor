CREATE OR REPLACE FUNCTION internal.can_view_profile(p_target UUID, p_role public.user_role, p_is_approved BOOLEAN)
RETURNS BOOLEAN AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF p_role = 'admin'::public.user_role
       OR (p_role = 'educator'::public.user_role AND p_is_approved) THEN
        RETURN TRUE;
    END IF;
    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;
    IF p_target = v_uid THEN
        RETURN TRUE;
    END IF;
    IF internal.is_admin() THEN
        RETURN TRUE;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.class_enrollments ce
        JOIN public.classes c ON c.id = ce.class_id
        WHERE ce.user_id = p_target
          AND c.educator_id = v_uid
    ) THEN
        RETURN TRUE;
    END IF;
    IF EXISTS (
        SELECT 1
        FROM public.forum_posts fp
        WHERE fp.author_id = p_target
          AND fp.class_id IN (SELECT internal.get_user_class_ids())
          AND (fp.type = 'general'::public.forum_post_type
               OR internal.video_visible_in_class(fp.video_id, fp.class_id))
    ) THEN
        RETURN TRUE;
    END IF;
    RETURN EXISTS (
        SELECT 1
        FROM public.forum_replies fr
        JOIN public.forum_posts fp ON fp.id = fr.post_id
        WHERE fr.author_id = p_target
          AND fr.is_deleted = FALSE
          AND fp.class_id IN (SELECT internal.get_user_class_ids())
          AND (fp.type = 'general'::public.forum_post_type
               OR internal.video_visible_in_class(fp.video_id, fp.class_id))
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.can_view_profile(UUID, public.user_role, BOOLEAN) IS 'Row filter of the profiles_public view: may the caller see this account''s name, avatar and role? TRUE for approved educators and admins regardless of caller (public-facing — every student must see their class educator, and anon SECURITY DEFINER callers such as the invite preview must resolve the educator''s name); for the caller themselves; for admins viewing anyone; for the educator of a class the target is currently enrolled in (their roster); and for the author of a VISIBLE forum post or live (non-tombstoned) reply in a class the caller belongs to — so forum attribution survives a student leaving the class, while a student can never enumerate classmates (or count a class) beyond the people who posted in threads they can see. Video Q&A threads count only where the caller can see the video (internal.video_visible_in_class), matching the forum select policies. SECURITY DEFINER, empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION public.get_class_invite_preview(p_token TEXT)
RETURNS TABLE (class_id UUID, class_title TEXT, educator_name TEXT, redeemable BOOLEAN, reason TEXT, pass_name TEXT)
AS $$
BEGIN
    RETURN QUERY
    SELECT
        c.id,
        c.title,
        COALESCE(NULLIF(TRIM(COALESCE(pp.display_name, CONCAT_WS(' ', pp.first_name, pp.last_name))), ''), 'An educator'),
        (ci.revoked_at IS NULL
            AND ci.redeemed_at IS NULL
            AND LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days') > NOW()),
        CASE
            WHEN ci.revoked_at IS NOT NULL THEN 'revoked'
            WHEN ci.redeemed_at IS NOT NULL THEN 'redeemed'
            WHEN LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days') <= NOW() THEN 'expired'
            ELSE 'valid'
        END,
        cp.name
    FROM public.class_invites ci
    JOIN public.classes c ON c.id = ci.class_id
    LEFT JOIN public.profiles pp ON pp.id = c.educator_id
    LEFT JOIN public.class_passes cp ON cp.id = ci.pass_id
    WHERE ci.token = p_token;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_class_invite_preview(TEXT) IS 'Public (anon-callable) read boundary for the invite landing page: given the secret token, returns the class title, the educator''s display name, whether the invite is still redeemable (with a reason of revoked / redeemed / expired / valid), and the audience pass name (pass_name; NULL = full-access invite). Expiry is the effective expiry — LEAST(COALESCE(expires_at, created_at + 7 days), created_at + 7 days) — so every invite, including legacy rows created with no expiry, dies within 7 days of creation. Leaks nothing beyond the title + name + pass label — never email, note, or issuer — and returns zero rows for unknown tokens, so there is no existence oracle without holding the 192-bit secret. The pass name is the same trust surface as the class title (revealed only to secret-holders). SECURITY DEFINER with empty search_path; the WHERE clause and column list ARE the boundary, following the get_public_educator_profile pattern. Reads the educator''s name from public.profiles directly (not profiles_public, whose row filter keys on the caller and admits nothing for anon).';

CREATE OR REPLACE FUNCTION public.educator_enroll_student_by_email(p_class_id UUID, p_email TEXT, p_pass_id UUID DEFAULT NULL)
RETURNS TABLE (status TEXT, student_id UUID, student_name TEXT)
AS $$
DECLARE
    v_uid    UUID := (SELECT auth.uid());
    v_target UUID;
    v_role   public.user_role;
    v_name   TEXT;
    v_exists BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to manage the roster.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may add students to this class.';
    END IF;

    IF p_pass_id IS NOT NULL AND internal.pass_class_id(p_pass_id) IS DISTINCT FROM p_class_id THEN
        RAISE EXCEPTION 'The selected pass does not belong to this class.';
    END IF;

    SELECT u.id INTO v_target
    FROM auth.users u
    WHERE LOWER(u.email) = LOWER(TRIM(p_email))
    LIMIT 1;

    IF v_target IS NULL THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_target;

    IF v_role IS DISTINCT FROM 'student'::public.user_role THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    SELECT COALESCE(
             NULLIF(TRIM(COALESCE(pp.display_name, CONCAT_WS(' ', pp.first_name, pp.last_name))), ''),
             'Student')
    INTO v_name
    FROM public.profiles pp
    WHERE pp.id = v_target;

    SELECT EXISTS (
        SELECT 1 FROM public.class_enrollments ce
        WHERE ce.user_id = v_target AND ce.class_id = p_class_id
    ) INTO v_exists;

    IF v_exists THEN
        RETURN QUERY SELECT 'already_enrolled'::TEXT, v_target, v_name;
        RETURN;
    END IF;

    IF p_pass_id IS NOT NULL THEN
        INSERT INTO public.class_enrollments (user_id, class_id, access_scope)
        VALUES (v_target, p_class_id, 'scoped'::public.enrollment_access)
        ON CONFLICT (user_id, class_id) DO NOTHING;
        INSERT INTO public.class_pass_holders (user_id, class_id, pass_id, granted_by)
        VALUES (v_target, p_class_id, p_pass_id, v_uid)
        ON CONFLICT (user_id, class_id, pass_id) DO NOTHING;
    ELSE
        INSERT INTO public.class_enrollments (user_id, class_id)
        VALUES (v_target, p_class_id)
        ON CONFLICT (user_id, class_id) DO NOTHING;
    END IF;

    RETURN QUERY SELECT 'enrolled'::TEXT, v_target, v_name;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.educator_enroll_student_by_email(UUID, TEXT, UUID) IS 'Educator/admin roster writer: resolves an email to a student user id (a step the class educator cannot do under RLS, since they cannot read auth.users / other profiles) and enrolls them into the given class. SECURITY DEFINER bypasses the admin/educator-only insert policy on class_enrollments, like enroll_in_free_class. Authorizes the caller as admin OR the class educator (a true EXCEPTION otherwise). Missing user and non-student role are collapsed into a single not_found status so the class owner cannot probe for educator/admin account emails (a residual student-email oracle for the owner is accepted, matching the invite-preview trust surface). Access Pass aware: an optional p_pass_id (validated to belong to p_class_id via internal.pass_class_id) makes a NEW enrollment scoped and adds the class_pass_holders row; already_enrolled returns unchanged and touches NOTHING — scope edits for existing students happen only in the roster access editor, never as a side effect of a duplicate add. Deliberately skips the is_published / price_cents checks — an explicit educator grant for a possibly-draft class, like redeem_class_invite. Does NOT touch user_video_progress (keyed by user+video, not enrollment), so re-adding a student restores their prior progress view. Returns status (enrolled | already_enrolled | not_found), the student id, and their display name (read from public.profiles directly — the target is not yet visible to the caller through profiles_public before enrolment).';

CREATE OR REPLACE FUNCTION public.get_educator_student_directory(p_class_id UUID)
RETURNS TABLE (
    student_id UUID,
    first_name TEXT,
    last_name TEXT,
    display_name TEXT,
    avatar_url TEXT,
    school TEXT,
    school_year TEXT,
    in_this_class BOOLEAN,
    other_classes TEXT[]
) AS $$
DECLARE
    v_uid   UUID := (SELECT auth.uid());
    v_owner UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to manage the roster.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may search this class''s students.';
    END IF;

    SELECT c.educator_id INTO v_owner FROM public.classes c WHERE c.id = p_class_id;
    IF v_owner IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        p.first_name,
        p.last_name,
        p.display_name,
        p.avatar_url,
        sp.school,
        sp.school_year,
        BOOL_OR(ce.class_id = p_class_id),
        COALESCE(ARRAY_AGG(c.title ORDER BY c.title) FILTER (WHERE ce.class_id <> p_class_id), ARRAY[]::TEXT[])
    FROM public.class_enrollments ce
    JOIN public.classes c ON c.id = ce.class_id AND c.educator_id = v_owner
    JOIN public.profiles p ON p.id = ce.user_id AND p.role = 'student'::public.user_role
    LEFT JOIN public.student_profiles sp ON sp.student_id = p.id
    GROUP BY p.id, p.first_name, p.last_name, p.display_name, p.avatar_url, sp.school, sp.school_year;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_educator_student_directory(UUID) IS 'The "Find a student" picker on /class/[id]/students: every student CURRENTLY enrolled in any class taught by p_class_id''s educator, with name, avatar, school, school year, whether they are already in p_class_id, and the titles of that educator''s OTHER classes they are in (the disambiguators for same-name students). Caller must be an admin OR the educator of p_class_id (RAISEs otherwise); an admin gets the class owner''s students, not the whole platform. Exposes nothing the educator cannot already see per student (get_class_student_detail shows the same fields for their enrolled students) — deliberately NOT a platform-wide search: strangers are reached only by invite link or exact email. SECURITY DEFINER, empty search_path, fully-qualified references.';

REVOKE EXECUTE ON FUNCTION public.get_educator_student_directory(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_educator_student_directory(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.educator_enroll_student_by_id(p_class_id UUID, p_student_id UUID, p_pass_id UUID DEFAULT NULL)
RETURNS TABLE (status TEXT, student_id UUID, student_name TEXT)
AS $$
DECLARE
    v_uid    UUID := (SELECT auth.uid());
    v_owner  UUID;
    v_name   TEXT;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to manage the roster.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may add students to this class.';
    END IF;

    IF p_pass_id IS NOT NULL AND internal.pass_class_id(p_pass_id) IS DISTINCT FROM p_class_id THEN
        RAISE EXCEPTION 'The selected pass does not belong to this class.';
    END IF;

    SELECT c.educator_id INTO v_owner FROM public.classes c WHERE c.id = p_class_id;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = p_student_id AND p.role = 'student'::public.user_role
    ) THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    IF NOT (SELECT internal.is_admin()) AND NOT EXISTS (
        SELECT 1
        FROM public.class_enrollments ce
        JOIN public.classes c ON c.id = ce.class_id
        WHERE ce.user_id = p_student_id AND c.educator_id = v_owner
    ) THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TEXT;
        RETURN;
    END IF;

    SELECT COALESCE(
             NULLIF(TRIM(COALESCE(p.display_name, CONCAT_WS(' ', p.first_name, p.last_name))), ''),
             'Student')
    INTO v_name
    FROM public.profiles p
    WHERE p.id = p_student_id;

    IF EXISTS (
        SELECT 1 FROM public.class_enrollments ce
        WHERE ce.user_id = p_student_id AND ce.class_id = p_class_id
    ) THEN
        RETURN QUERY SELECT 'already_enrolled'::TEXT, p_student_id, v_name;
        RETURN;
    END IF;

    IF p_pass_id IS NOT NULL THEN
        INSERT INTO public.class_enrollments (user_id, class_id, access_scope)
        VALUES (p_student_id, p_class_id, 'scoped'::public.enrollment_access)
        ON CONFLICT (user_id, class_id) DO NOTHING;
        INSERT INTO public.class_pass_holders (user_id, class_id, pass_id, granted_by)
        VALUES (p_student_id, p_class_id, p_pass_id, v_uid)
        ON CONFLICT (user_id, class_id, pass_id) DO NOTHING;
    ELSE
        INSERT INTO public.class_enrollments (user_id, class_id)
        VALUES (p_student_id, p_class_id)
        ON CONFLICT (user_id, class_id) DO NOTHING;
    END IF;

    RETURN QUERY SELECT 'enrolled'::TEXT, p_student_id, v_name;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.educator_enroll_student_by_id(UUID, UUID, UUID) IS 'Roster writer behind the "Find a student" picker — the by-id twin of educator_enroll_student_by_email. Authorizes the caller as admin OR the class educator; the target must be a role=student account CURRENTLY enrolled in some class taught by p_class_id''s educator (the picker''s directory) unless the caller is an admin — so a forged id can never enroll a stranger (a stranger''s route is an invite link or their exact email). Every non-qualifying target collapses to not_found. Access Pass aware exactly like the email RPC: an optional p_pass_id (validated to p_class_id) makes a NEW enrollment scoped and adds the class_pass_holders row; already_enrolled touches nothing. Skips the published/price checks (explicit educator grant). Returns status (enrolled | already_enrolled | not_found), the student id, and their display name.';

REVOKE EXECUTE ON FUNCTION public.educator_enroll_student_by_id(UUID, UUID, UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.educator_enroll_student_by_id(UUID, UUID, UUID) TO authenticated;
