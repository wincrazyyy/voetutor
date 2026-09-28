ALTER TABLE public.class_invites
    ADD COLUMN invited_user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE ON UPDATE CASCADE,
    ADD COLUMN declined_at TIMESTAMPTZ;
COMMENT ON COLUMN public.class_invites.invited_user_id IS 'Set = an account-targeted invitation, created from the "Find a student" picker for a student NOT yet in any of the educator''s classes (invite_student_to_class). Only that account can redeem it (redeem_class_invite), and it surfaces on their dashboard (get_my_class_invitations) with Join / Decline. The educator sees the invitee''s name and photo (internal.can_view_profile) but nothing else until they join. NULL = an ordinary share-the-link invite. ON DELETE CASCADE: deleting the invited account removes the invitation.';
COMMENT ON COLUMN public.class_invites.declined_at IS 'Stamped when the invited student declines (decline_class_invitation). A declined invite can never be redeemed, and the same class cannot re-invite that student for 30 days (invite_student_to_class) — the anti-spam rule.';
CREATE INDEX idx_class_invites_invited_user_id ON public.class_invites(invited_user_id) WHERE invited_user_id IS NOT NULL;
CREATE UNIQUE INDEX uniq_class_invites_open_targeted ON public.class_invites(class_id, invited_user_id)
    WHERE invited_user_id IS NOT NULL AND revoked_at IS NULL AND redeemed_at IS NULL AND declined_at IS NULL;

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
        FROM public.class_invites ci
        JOIN public.classes c ON c.id = ci.class_id
        WHERE ci.invited_user_id = p_target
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
COMMENT ON FUNCTION internal.can_view_profile(UUID, public.user_role, BOOLEAN) IS 'Row filter of the profiles_public view: may the caller see this account''s name, avatar and role? TRUE for approved educators and admins regardless of caller (public-facing — every student must see their class educator, and anon SECURITY DEFINER callers such as the invite preview must resolve the educator''s name); for the caller themselves; for admins viewing anyone; for the educator of a class the target is currently enrolled in (their roster); for the educator of a class that sent the target an account invitation (class_invites.invited_user_id — the same name + photo the platform search already showed them); and for the author of a VISIBLE forum post or live (non-tombstoned) reply in a class the caller belongs to — so forum attribution survives a student leaving the class, while a student can never enumerate classmates (or count a class) beyond the people who posted in threads they can see. Video Q&A threads count only where the caller can see the video (internal.video_visible_in_class), matching the forum select policies. SECURITY DEFINER, empty search_path, fully-qualified references.';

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
            AND ci.declined_at IS NULL
            AND ci.redeemed_at IS NULL
            AND LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days') > NOW()),
        CASE
            WHEN ci.revoked_at IS NOT NULL OR ci.declined_at IS NOT NULL THEN 'revoked'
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

CREATE OR REPLACE FUNCTION public.redeem_class_invite(p_token TEXT)
RETURNS UUID AS $$
DECLARE
    v_uid       UUID := (SELECT auth.uid());
    v_invite    public.class_invites%ROWTYPE;
    v_educator  UUID;
    v_caller_email TEXT;
    v_effective_expiry TIMESTAMPTZ;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to accept this invite.';
    END IF;

    SELECT * INTO v_invite FROM public.class_invites WHERE token = p_token FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'This invite link is not valid.';
    END IF;
    IF v_invite.revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'This invite has been revoked.';
    END IF;
    IF v_invite.declined_at IS NOT NULL THEN
        RAISE EXCEPTION 'This invitation was declined.';
    END IF;
    IF v_invite.invited_user_id IS NOT NULL AND v_invite.invited_user_id IS DISTINCT FROM v_uid THEN
        RAISE EXCEPTION 'This invitation was sent to a different account.';
    END IF;
    v_effective_expiry := LEAST(
        COALESCE(v_invite.expires_at, v_invite.created_at + INTERVAL '7 days'),
        v_invite.created_at + INTERVAL '7 days');
    IF v_effective_expiry <= NOW() THEN
        RAISE EXCEPTION 'This invite has expired.';
    END IF;

    /* Idempotent: the same user re-opening their already-redeemed link just lands in the class. */
    IF v_invite.redeemed_at IS NOT NULL THEN
        IF v_invite.redeemed_by = v_uid THEN
            IF v_invite.pass_id IS NOT NULL THEN
                INSERT INTO public.class_enrollments (user_id, class_id, access_scope)
                VALUES (v_uid, v_invite.class_id, 'scoped'::public.enrollment_access)
                ON CONFLICT (user_id, class_id) DO NOTHING;
                INSERT INTO public.class_pass_holders (user_id, class_id, pass_id, granted_by)
                VALUES (v_uid, v_invite.class_id, v_invite.pass_id, v_invite.created_by)
                ON CONFLICT (user_id, class_id, pass_id) DO NOTHING;
            ELSE
                INSERT INTO public.class_enrollments (user_id, class_id)
                VALUES (v_uid, v_invite.class_id)
                ON CONFLICT (user_id, class_id) DO UPDATE SET access_scope = 'full'::public.enrollment_access;
                DELETE FROM public.class_pass_holders
                WHERE user_id = v_uid AND class_id = v_invite.class_id;
            END IF;
            RETURN v_invite.class_id;
        END IF;
        RAISE EXCEPTION 'This invite has already been used.';
    END IF;

    /* Optional email binding. */
    IF v_invite.email IS NOT NULL THEN
        SELECT email INTO v_caller_email FROM auth.users WHERE id = v_uid;
        IF LOWER(v_caller_email) IS DISTINCT FROM LOWER(v_invite.email) THEN
            RAISE EXCEPTION 'This invite was issued for a different email address.';
        END IF;
    END IF;

    SELECT educator_id INTO v_educator FROM public.classes WHERE id = v_invite.class_id;
    IF v_educator = v_uid THEN
        RAISE EXCEPTION 'You teach this class — you cannot enrol as a student.';
    END IF;

    IF v_invite.pass_id IS NOT NULL THEN
        /* Scoped invite: enroll scoped; NEVER downgrade an existing enrollment. */
        INSERT INTO public.class_enrollments (user_id, class_id, access_scope)
        VALUES (v_uid, v_invite.class_id, 'scoped'::public.enrollment_access)
        ON CONFLICT (user_id, class_id) DO NOTHING;
        INSERT INTO public.class_pass_holders (user_id, class_id, pass_id, granted_by)
        VALUES (v_uid, v_invite.class_id, v_invite.pass_id, v_invite.created_by)
        ON CONFLICT (user_id, class_id, pass_id) DO NOTHING;
    ELSE
        /* Full invite: enroll full; UPGRADES an existing scoped enrollment (the invite is an
           explicit educator grant — this is the trial-to-paid manual upgrade path via link). */
        INSERT INTO public.class_enrollments (user_id, class_id)
        VALUES (v_uid, v_invite.class_id)
        ON CONFLICT (user_id, class_id) DO UPDATE SET access_scope = 'full'::public.enrollment_access;
        DELETE FROM public.class_pass_holders
        WHERE user_id = v_uid AND class_id = v_invite.class_id;
    END IF;

    UPDATE public.class_invites
    SET redeemed_by = v_uid, redeemed_at = NOW()
    WHERE id = v_invite.id;

    RETURN v_invite.class_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.redeem_class_invite(TEXT) IS 'The manual-payment enrollment writer. Validates the secret invite token (exists, not revoked, not past its effective expiry — LEAST(COALESCE(expires_at, created_at + 7 days), created_at + 7 days), so every invite, including legacy rows created with no expiry, dies within 7 days of creation), enforces single use (idempotent for the same caller — re-opening a redeemed link just re-lands them in the class; anyone else is rejected), honors the optional email binding against auth.users and the account binding (invited_user_id — only that account may redeem), rejects a declined invitation, and blocks the class educator from self-enrolling, then inserts the class_enrollments row and stamps redeemed_by / redeemed_at. Access Pass aware: a scoped invite (pass_id set) enrolls with access_scope = scoped and adds the class_pass_holders row, NEVER downgrading an existing enrollment (ON CONFLICT DO NOTHING); a full invite (pass_id NULL) enrolls full and UPGRADES an existing scoped enrollment in place (ON CONFLICT DO UPDATE), clearing the student''s holder rows — the deliberate trial-to-paid link upgrade path. The same branch applies on the idempotent same-redeemer re-open. SECURITY DEFINER bypasses the admin/educator-only insert policy on class_enrollments (the holder-row write is likewise sanctioned), exactly like enroll_in_free_class. Deliberately does NOT require is_published or price_cents = 0 — the invite is an explicit grant for an externally-paid (possibly draft) class. SELECT ... FOR UPDATE locks the invite row so two concurrent redeems cannot both win the single use. Returns the class_id for the post-join redirect.';

CREATE OR REPLACE FUNCTION internal.mask_email(p_email TEXT)
RETURNS TEXT AS $$
DECLARE
    v_local  TEXT;
    v_domain TEXT;
    v_tld    TEXT;
BEGIN
    IF p_email IS NULL OR POSITION('@' IN p_email) = 0 THEN
        RETURN NULL;
    END IF;
    v_local := SPLIT_PART(p_email, '@', 1);
    v_domain := SPLIT_PART(p_email, '@', 2);
    v_tld := CASE
        WHEN POSITION('.' IN v_domain) > 0 THEN '.' || REVERSE(SPLIT_PART(REVERSE(v_domain), '.', 1))
        ELSE ''
    END;
    RETURN LOWER(LEFT(v_local, CASE WHEN CHAR_LENGTH(v_local) <= 2 THEN 1 ELSE 2 END))
        || '•••@' || LOWER(LEFT(v_domain, 1)) || '•••' || LOWER(v_tld);
END;
$$ LANGUAGE plpgsql IMMUTABLE SET search_path = '';
COMMENT ON FUNCTION internal.mask_email(TEXT) IS 'Masks an email for display to people who must not learn it: the first two characters of the local part (one if it is that short), the first character of the domain and the top-level domain — alice.chan@gmail.com becomes al•••@g•••.com. Enough for an educator to confirm "is this you?" with a student, never enough to contact them or learn a school domain.';

CREATE OR REPLACE FUNCTION public.search_platform_students(p_class_id UUID, p_query TEXT)
RETURNS TABLE (
    student_id UUID,
    first_name TEXT,
    last_name TEXT,
    display_name TEXT,
    avatar_url TEXT,
    email_hint TEXT,
    invite_status TEXT
) AS $$
DECLARE
    v_uid    UUID := (SELECT auth.uid());
    v_owner  UUID;
    v_query  TEXT := LOWER(BTRIM(COALESCE(p_query, '')));
    v_tokens TEXT[];
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to search students.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may search students for this class.';
    END IF;

    IF CHAR_LENGTH(v_query) < 3 THEN
        RETURN;
    END IF;
    v_tokens := REGEXP_SPLIT_TO_ARRAY(v_query, '\s+');

    SELECT c.educator_id INTO v_owner FROM public.classes c WHERE c.id = p_class_id;

    RETURN QUERY
    SELECT
        p.id,
        p.first_name,
        p.last_name,
        p.display_name,
        p.avatar_url,
        internal.mask_email(u.email::TEXT),
        CASE
            WHEN EXISTS (
                SELECT 1 FROM public.class_invites ci
                WHERE ci.class_id = p_class_id
                  AND ci.invited_user_id = p.id
                  AND ci.revoked_at IS NULL
                  AND ci.redeemed_at IS NULL
                  AND ci.declined_at IS NULL
                  AND LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days') > NOW()
            ) THEN 'pending'
            WHEN EXISTS (
                SELECT 1 FROM public.class_invites ci
                WHERE ci.class_id = p_class_id
                  AND ci.invited_user_id = p.id
                  AND ci.declined_at > NOW() - INTERVAL '30 days'
            ) THEN 'declined'
            ELSE NULL
        END
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.role = 'student'::public.user_role
      AND NOT EXISTS (
          SELECT 1 FROM UNNEST(v_tokens) AS t(token)
          WHERE POSITION(t.token IN LOWER(CONCAT_WS(' ', p.first_name, p.last_name, p.display_name))) = 0
      )
      AND NOT EXISTS (
          SELECT 1
          FROM public.class_enrollments ce
          JOIN public.classes c ON c.id = ce.class_id
          WHERE ce.user_id = p.id AND c.educator_id = v_owner
      )
    ORDER BY LOWER(COALESCE(NULLIF(BTRIM(p.display_name), ''), CONCAT_WS(' ', p.first_name, p.last_name))), p.id
    LIMIT 10;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.search_platform_students(UUID, TEXT) IS 'The "Other students" half of the Find a student picker: VOETutor students who are NOT currently in any class of p_class_id''s educator, matched by name (every whitespace-separated word must appear in first/last/display name; POSITION, so the query cannot inject LIKE wildcards). Anti-enumeration by construction: a query under 3 characters returns nothing and at most 10 rows come back. Returns ONLY name, avatar and a masked email (internal.mask_email) to tell same-name students apart — never school, contact details or class memberships — plus whether this class already has a pending invitation for them or they declined one in the last 30 days. Caller must be an admin or the educator of p_class_id. Educators then INVITE (invite_student_to_class); the student chooses to join, and only then does the educator see anything more.';

REVOKE EXECUTE ON FUNCTION public.search_platform_students(UUID, TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.search_platform_students(UUID, TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.invite_student_to_class(p_class_id UUID, p_student_id UUID, p_pass_id UUID DEFAULT NULL)
RETURNS TABLE (status TEXT, invite_id UUID) AS $$
DECLARE
    v_uid      UUID := (SELECT auth.uid());
    v_open     RECORD;
    v_new_id   UUID;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to invite students.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may invite students to this class.';
    END IF;

    IF p_pass_id IS NOT NULL AND internal.pass_class_id(p_pass_id) IS DISTINCT FROM p_class_id THEN
        RAISE EXCEPTION 'The selected pass does not belong to this class.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = p_student_id AND p.role = 'student'::public.user_role
    ) THEN
        RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.class_enrollments ce
        WHERE ce.user_id = p_student_id AND ce.class_id = p_class_id
    ) THEN
        RETURN QUERY SELECT 'already_enrolled'::TEXT, NULL::UUID;
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.class_invites ci
        WHERE ci.class_id = p_class_id
          AND ci.invited_user_id = p_student_id
          AND ci.declined_at > NOW() - INTERVAL '30 days'
    ) THEN
        RETURN QUERY SELECT 'declined_recently'::TEXT, NULL::UUID;
        RETURN;
    END IF;

    SELECT ci.id, ci.created_at, ci.expires_at INTO v_open
    FROM public.class_invites ci
    WHERE ci.class_id = p_class_id
      AND ci.invited_user_id = p_student_id
      AND ci.revoked_at IS NULL
      AND ci.redeemed_at IS NULL
      AND ci.declined_at IS NULL
    FOR UPDATE;

    IF FOUND THEN
        IF LEAST(COALESCE(v_open.expires_at, v_open.created_at + INTERVAL '7 days'), v_open.created_at + INTERVAL '7 days') > NOW() THEN
            RETURN QUERY SELECT 'already_invited'::TEXT, v_open.id;
            RETURN;
        END IF;
        UPDATE public.class_invites SET revoked_at = NOW() WHERE id = v_open.id;
    END IF;

    BEGIN
        INSERT INTO public.class_invites (class_id, pass_id, created_by, invited_user_id)
        VALUES (p_class_id, p_pass_id, v_uid, p_student_id)
        RETURNING id INTO v_new_id;
    EXCEPTION WHEN unique_violation THEN
        RETURN QUERY SELECT 'already_invited'::TEXT, NULL::UUID;
        RETURN;
    END;

    RETURN QUERY SELECT 'invited'::TEXT, v_new_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.invite_student_to_class(UUID, UUID, UUID) IS 'Creates an account-targeted invitation (class_invites.invited_user_id) from the Find a student picker. Caller must be an admin or the educator of p_class_id; the target must be a role=student account (else not_found). Returns already_enrolled for a current member, declined_recently if they declined an invitation to this class in the last 30 days (anti-spam), already_invited while an open invitation is live (an expired open one is retired and replaced), else invited. uniq_class_invites_open_targeted backs the one-open-invitation rule under concurrency. Access Pass aware via p_pass_id (validated to p_class_id); redeeming applies it exactly like a scoped link invite. Expires within 7 days like every invite. The student sees it on their dashboard (get_my_class_invitations) and chooses Join or Decline.';

REVOKE EXECUTE ON FUNCTION public.invite_student_to_class(UUID, UUID, UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.invite_student_to_class(UUID, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_class_invitations()
RETURNS TABLE (
    invite_id UUID,
    token TEXT,
    class_id UUID,
    class_title TEXT,
    educator_name TEXT,
    educator_avatar_url TEXT,
    pass_name TEXT,
    expires_at TIMESTAMPTZ
) AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF v_uid IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        ci.id,
        ci.token,
        c.id,
        c.title,
        COALESCE(NULLIF(BTRIM(COALESCE(ep.display_name, CONCAT_WS(' ', ep.first_name, ep.last_name))), ''), 'An educator'),
        COALESCE(ep.avatar_url, epp.avatar_url),
        cp.name,
        LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days')
    FROM public.class_invites ci
    JOIN public.classes c ON c.id = ci.class_id
    LEFT JOIN public.profiles ep ON ep.id = c.educator_id
    LEFT JOIN public.educator_profiles epp ON epp.educator_id = c.educator_id
    LEFT JOIN public.class_passes cp ON cp.id = ci.pass_id
    WHERE ci.invited_user_id = v_uid
      AND ci.revoked_at IS NULL
      AND ci.redeemed_at IS NULL
      AND ci.declined_at IS NULL
      AND LEAST(COALESCE(ci.expires_at, ci.created_at + INTERVAL '7 days'), ci.created_at + INTERVAL '7 days') > NOW()
      AND NOT EXISTS (
          SELECT 1 FROM public.class_enrollments ce
          WHERE ce.user_id = v_uid AND ce.class_id = ci.class_id
      )
    ORDER BY ci.created_at DESC;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_my_class_invitations() IS 'The signed-in student''s open account invitations (class_invites.invited_user_id = caller, not revoked / redeemed / declined / expired, and not already a member) for the dashboard Join / Decline card: class title, the educator''s name and avatar, the Access Pass name for a trial/partial invite, the effective expiry, and the token the Join button redeems via redeem_class_invite. Students cannot read class_invites under RLS, so this column list is their whole view of it — never the educator''s private note, the issuer, or any email.';

REVOKE EXECUTE ON FUNCTION public.get_my_class_invitations() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_my_class_invitations() TO authenticated;

CREATE OR REPLACE FUNCTION public.decline_class_invitation(p_invite_id UUID)
RETURNS VOID AS $$
BEGIN
    UPDATE public.class_invites
    SET declined_at = NOW()
    WHERE id = p_invite_id
      AND invited_user_id = (SELECT auth.uid())
      AND revoked_at IS NULL
      AND redeemed_at IS NULL
      AND declined_at IS NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.decline_class_invitation(UUID) IS 'The invited student declines an account invitation. Self-scoped (invited_user_id must be the caller), idempotent, and only touches an open invitation. Declining blocks redemption and stops the same class re-inviting them for 30 days.';

REVOKE EXECUTE ON FUNCTION public.decline_class_invitation(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.decline_class_invitation(UUID) TO authenticated;
