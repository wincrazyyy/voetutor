CREATE OR REPLACE FUNCTION internal.can_view_profile(p_target UUID, p_role public.user_role, p_is_approved BOOLEAN)
RETURNS BOOLEAN AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF v_uid IS NULL THEN
        RETURN FALSE;
    END IF;
    IF p_target = v_uid THEN
        RETURN TRUE;
    END IF;
    IF p_role = 'admin'::public.user_role
       OR (p_role = 'educator'::public.user_role AND p_is_approved) THEN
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
COMMENT ON FUNCTION internal.can_view_profile(UUID, public.user_role, BOOLEAN) IS 'Row filter of the profiles_public view: may the caller see this account''s name, avatar and role? TRUE for the caller themselves; for approved educators and admins (public-facing, and every student must see their class educator); for admins viewing anyone; for the educator of a class the target is currently enrolled in (their roster); and for the author of a VISIBLE forum post or live (non-tombstoned) reply in a class the caller belongs to — so forum attribution survives a student leaving the class, while a student can never enumerate classmates (or count a class) beyond the people who posted in threads they can see. Video Q&A threads count only where the caller can see the video (internal.video_visible_in_class), matching the forum select policies. SECURITY DEFINER, empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION internal.can_view_student_progress(p_user UUID, p_video UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
        FROM public.video_placements vp
        JOIN public.class_enrollments ce
          ON ce.class_id = internal.placement_class_id(vp.topic_id, vp.subtopic_id)
         AND ce.user_id = p_user
        JOIN public.classes c ON c.id = ce.class_id
        WHERE vp.video_id = p_video
          AND c.educator_id = (SELECT auth.uid())
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.can_view_student_progress(UUID, UUID) IS 'Educator branch of progress_select_authorized: TRUE when the caller teaches a class that p_video is placed in (topic- or subtopic-level, via internal.placement_class_id) AND p_user is CURRENTLY enrolled in that class. Leaving or being removed from the class ends the educator''s view of the student''s progress; re-enrolling restores it (the rows are keyed by user + video and never deleted on unenrol). SECURITY DEFINER so the policy never reads video_placements / class_enrollments under RLS. Empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION internal.protect_forum_post_ownership()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        IF NEW.author_id IS DISTINCT FROM OLD.author_id
           AND NOT (NEW.author_id IS NULL AND pg_trigger_depth() > 1) THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Post authorship cannot be reassigned.';
        END IF;
        IF NEW.class_id IS DISTINCT FROM OLD.class_id THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Posts cannot be moved between classes.';
        END IF;
        IF (NEW.title IS DISTINCT FROM OLD.title OR NEW.content IS DISTINCT FROM OLD.content)
           AND OLD.author_id IS DISTINCT FROM (SELECT auth.uid()) THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Only the author may edit a post (moderators may only remove it).';
        END IF;
        IF NEW.is_pinned IS DISTINCT FROM OLD.is_pinned AND NOT internal.is_class_educator(OLD.class_id) THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Only the class educator or an admin can pin or unpin a thread.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_forum_post_ownership() IS 'Prevents users (incl. the post author) from tampering with a forum post''s authorship, class association, body, or pin state. Authorship/class moves are admin-only — except the author_id -> NULL write the ON DELETE SET NULL cascade performs when the author''s account is deleted (a nested write, pg_trigger_depth() > 1, never reachable from a user statement), which keeps the thread as a "deleted account" post. Title/content may be changed only by the author (or an admin): the class educator moderates by resolving, pinning or deleting, never by rewriting a student''s words — and nobody can rewrite a deleted account''s post. The pin flag is reserved to the class educator (internal.is_class_educator) or an admin.';

CREATE OR REPLACE FUNCTION internal.protect_forum_reply_integrity()
RETURNS TRIGGER AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;
    IF NOT internal.is_admin() THEN
        IF NEW.author_id IS DISTINCT FROM OLD.author_id THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Reply authorship cannot be reassigned.';
        END IF;
        IF NEW.post_id IS DISTINCT FROM OLD.post_id OR NEW.parent_reply_id IS DISTINCT FROM OLD.parent_reply_id THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Replies cannot be moved between threads.';
        END IF;
        IF NEW.content IS DISTINCT FROM OLD.content
           AND OLD.author_id IS DISTINCT FROM (SELECT auth.uid())
           AND NOT (OLD.is_deleted = FALSE AND NEW.is_deleted = TRUE) THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Only the author may edit a reply (moderators may only remove it).';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_forum_reply_integrity() IS 'Anti-tampering guard for forum_replies UPDATEs. Non-admins cannot reassign authorship or move a reply to another thread/parent, and may not rewrite a body that is not their own — except a class educator (or the author) may blank the content while tombstoning it (is_deleted false -> true), which backs the soft-delete moderation path. A reply whose author account was deleted (author_id NULL) can be edited by nobody but an admin (IS DISTINCT FROM, so a NULL author never slips through). Depth-guarded so the upvote-ledger maintenance write and the author-deletion SET NULL cascade pass.';

ALTER TABLE public.forum_posts ALTER COLUMN author_id DROP NOT NULL;
ALTER TABLE public.forum_posts DROP CONSTRAINT forum_posts_author_id_fkey;
ALTER TABLE public.forum_posts ADD CONSTRAINT forum_posts_author_id_fkey
    FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE SET NULL ON UPDATE CASCADE;
COMMENT ON COLUMN public.forum_posts.author_id IS 'The post author. ON DELETE SET NULL (not CASCADE): deleting an account keeps the thread and its replies intact and renders it as from a "Deleted account" (Reddit-style); internal.protect_forum_post_ownership permits only that cascade to null it. New posts always carry the author (insert policy requires author_id = auth.uid()).';

ALTER TABLE public.forum_replies ALTER COLUMN author_id DROP NOT NULL;
ALTER TABLE public.forum_replies DROP CONSTRAINT forum_replies_author_id_fkey;
ALTER TABLE public.forum_replies ADD CONSTRAINT forum_replies_author_id_fkey
    FOREIGN KEY (author_id) REFERENCES public.profiles(id) ON DELETE SET NULL ON UPDATE CASCADE;
COMMENT ON COLUMN public.forum_replies.author_id IS 'The reply author. ON DELETE SET NULL (not CASCADE): deleting an account keeps the reply in the thread as from a "Deleted account" so conversations below it survive. New replies always carry the author (insert policy requires author_id = auth.uid()).';

CREATE OR REPLACE VIEW public.profiles_public
WITH (security_invoker = off) AS
SELECT p.id, p.first_name, p.last_name, p.display_name,
       CASE
           WHEN p.role = 'admin'::public.user_role AND NOT (SELECT internal.is_admin())
               THEN 'educator'::public.user_role
           ELSE p.role
       END AS role,
       p.is_approved,
       COALESCE(p.avatar_url, ep.avatar_url) AS avatar_url
FROM public.profiles p
LEFT JOIN public.educator_profiles ep ON ep.educator_id = p.id
WHERE internal.can_view_profile(p.id, p.role, p.is_approved);
COMMENT ON VIEW public.profiles_public IS 'Sanctioned cross-user projection of the profiles table (LEFT JOINed to educator_profiles for the public avatar_url). Runs with security_invoker = off (deliberate): the view bypasses RLS on profiles AND educator_profiles, so its boundary is BOTH the column list AND the row filter internal.can_view_profile — the caller sees themselves, approved educators and admins, everyone if they are an admin, their own enrolled students if they teach, and the authors of forum content they can see in their classes. A student can therefore never list classmates or count a class; forum attribution survives a student leaving. The role column masks admin as educator for non-admin callers (admin status is never surfaced to students or educators). Deliberately omits created_at/updated_at, email and every sensitive field. avatar_url is COALESCE(profiles.avatar_url, educator_profiles.avatar_url) — the Settings account avatar wins, falling back to the educator masthead photo. App code MUST JOIN against this view (not the underlying table) when rendering another user''s identity; a NULL embed means the account was deleted (forum author_id is ON DELETE SET NULL) or is not visible to the caller. Any column added here becomes readable by everyone the row filter admits. Defined AFTER educator_profiles so db diff''s in-order rebuild can resolve the join. The SELECT GRANT is limited to authenticated.';

GRANT SELECT ON public.profiles_public TO authenticated;

DROP POLICY progress_select_authorized ON public.user_video_progress;
CREATE POLICY progress_select_authorized ON public.user_video_progress
    FOR SELECT TO authenticated
    USING (
        (SELECT internal.is_admin())
        OR user_id = (SELECT auth.uid())
        OR internal.can_view_student_progress(user_id, video_id)
    );
COMMENT ON POLICY progress_select_authorized ON public.user_video_progress IS 'Students read their own telemetry; admins read all; an educator reads a student''s progress on a video only while that student is CURRENTLY enrolled in a class the educator teaches where the video is placed (internal.can_view_student_progress, topic- or subtopic-level). Leaving the class ends the educator''s view; re-enrolling restores it.';
