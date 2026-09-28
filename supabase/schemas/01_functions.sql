/* ==========  01_functions.sql  ==========
   Every SECURITY DEFINER and trigger function in the project lives here,
   processed before tables. PL/pgSQL bodies are parsed at CREATE time but
   reference resolution is deferred to first execution, so forward refs
   (e.g. trigger functions referencing public.X tables, or each other)
   are intentional and safe. The internal schema isolates helpers and
   trigger functions from PostgREST; only the two RPC entry points at
   the bottom (approve_educator, enroll_in_free_class) live in public. */

/* ==========  PRIVATE SCHEMA FOR HELPER & TRIGGER FUNCTIONS  ========== */

CREATE SCHEMA IF NOT EXISTS internal;
COMMENT ON SCHEMA internal IS 'Unexposed schema for SECURITY DEFINER trigger and RLS-helper functions. PostgREST does not expose this schema, so functions here cannot be invoked as RPCs from the client. Public RPC entry points (approve_educator, enroll_in_free_class) deliberately stay in the public schema.';

GRANT USAGE ON SCHEMA internal TO authenticated, anon, service_role;

/* ==========  GENERIC TRIGGER FUNCTIONS  ========== */

CREATE OR REPLACE FUNCTION internal.set_current_timestamp_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.set_current_timestamp_updated_at() IS 'Generic trigger function to enforce accurate audit trails for record modifications.';

CREATE OR REPLACE FUNCTION internal.set_forum_post_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.set_forum_post_updated_at() IS 'Variant of set_current_timestamp_updated_at scoped to forum_posts. Skips the timestamp bump when the update originates inside a nested trigger chain (i.e., the upvote-ledger maintenance trigger), so endorsements do not pollute the post modification timestamp. User-issued edits still arrive at depth 1 and bump updated_at as expected.';

CREATE OR REPLACE FUNCTION internal.set_forum_reply_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.set_forum_reply_updated_at() IS 'Reply analogue of set_forum_post_updated_at. Skips the timestamp bump when fired inside a nested trigger chain (the forum_reply_upvotes ledger maintenance), so comment endorsements never mark a reply as edited. User-issued content edits and soft-deletes arrive at depth 1 and bump updated_at.';

CREATE OR REPLACE FUNCTION internal.set_announcement_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    IF (to_jsonb(NEW) - 'is_pinned' - 'updated_at') = (to_jsonb(OLD) - 'is_pinned' - 'updated_at') THEN
        NEW.updated_at = OLD.updated_at;
        RETURN NEW;
    END IF;
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.set_announcement_updated_at() IS 'Column-aware variant of set_current_timestamp_updated_at scoped to announcements. Compares the row with is_pinned and updated_at masked out: when nothing else changed (a pin or unpin, or a no-op update) the previous updated_at is preserved, so the card never shows an edited marker for a sticky flip; any content edit still arrives here and bumps updated_at as before. Also discards a caller-supplied updated_at on a pin-only update.';

CREATE OR REPLACE FUNCTION internal.maintain_class_published_at()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.is_published = TRUE AND NEW.published_at IS NULL THEN
            NEW.published_at = NOW();
        ELSIF NEW.is_published = FALSE THEN
            NEW.published_at = NULL;
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.is_published = TRUE AND OLD.is_published = FALSE THEN
        NEW.published_at = NOW();
    ELSIF NEW.is_published = FALSE AND OLD.is_published = TRUE THEN
        NEW.published_at = NULL;
    ELSIF NEW.is_published = OLD.is_published THEN
        NEW.published_at = OLD.published_at;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.maintain_class_published_at() IS 'Drives classes.published_at deterministically from is_published transitions: stamps NOW() when a class is published, clears the value when it is unpublished, and ignores any caller-supplied value when is_published has not changed. Removes a sliver of trust from the application layer — the timestamp cannot lie.';

CREATE OR REPLACE FUNCTION internal.handle_new_user()
RETURNS TRIGGER AS $$
DECLARE
    v_intended TEXT := NEW.raw_user_meta_data->>'intended_role';
    v_role public.user_role;
    v_is_approved BOOLEAN;
BEGIN
    IF v_intended = 'educator' THEN
        v_role := 'educator'::public.user_role;
        v_is_approved := FALSE;
    ELSE
        v_role := 'student'::public.user_role;
        v_is_approved := TRUE;
    END IF;

    INSERT INTO public.profiles (id, first_name, last_name, display_name, role, is_approved, must_change_password)
    VALUES (
        NEW.id,
        NEW.raw_user_meta_data->>'first_name',
        NEW.raw_user_meta_data->>'last_name',
        NEW.raw_user_meta_data->>'display_name',
        v_role,
        v_is_approved,
        COALESCE(
            v_role = 'student'::public.user_role
            AND NEW.raw_user_meta_data->>'must_change_password' = 'true',
            FALSE
        )
    );

    /* Students provide extra enrollment details at sign-up (passed in signup metadata); persist them
       into the sidecar. Values are truncated to the column caps so an oversized metadata payload can
       never abort account creation, and blanks collapse to NULL. */
    IF v_role = 'student'::public.user_role THEN
        INSERT INTO public.student_profiles (
            student_id, whatsapp_number, school, school_year, target_grade
        )
        VALUES (
            NEW.id,
            LEFT(NULLIF(NEW.raw_user_meta_data->>'whatsapp_number', ''), 50),
            LEFT(NULLIF(NEW.raw_user_meta_data->>'school', ''), 200),
            LEFT(NULLIF(NEW.raw_user_meta_data->>'school_year', ''), 60),
            LEFT(NULLIF(NEW.raw_user_meta_data->>'target_grade', ''), 100)
        );
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.handle_new_user() IS 'Automates profile provisioning upon identity creation. Reads intended_role from user-controlled metadata but constrains the resulting state: educator implies is_approved = FALSE (gated until an admin promotes them); anything else lands on a fully-approved student. The admin role is never assignable from this path, neutralising privilege escalation via signup metadata. Also intakes must_change_password from signup metadata for students only, via a string comparison wrapped in COALESCE(..., FALSE): a boolean cast would abort on garbage metadata, and a bare comparison yields NULL when the key is absent (every student self-signup / invite signup), which would violate the NOT NULL column and abort signup — COALESCE pins the default to FALSE. TRUE marks accounts provisioned by an educator/admin with a temporary password.';

CREATE OR REPLACE FUNCTION internal.maintain_forum_post_upvote_count()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE public.forum_posts SET upvotes = upvotes + 1 WHERE id = NEW.post_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE public.forum_posts SET upvotes = GREATEST(upvotes - 1, 0) WHERE id = OLD.post_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.maintain_forum_post_upvote_count() IS 'Maintains the denormalized forum_posts.upvotes counter in lockstep with the forum_post_upvotes ledger. Runs as SECURITY DEFINER (search_path empty, fully-qualified references) so the upvoter (who is typically not the post owner) can mutate the counter despite forum_posts RLS.';

CREATE OR REPLACE FUNCTION internal.maintain_forum_reply_upvote_count()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        UPDATE public.forum_replies SET upvotes = upvotes + 1 WHERE id = NEW.reply_id;
        RETURN NEW;
    ELSIF TG_OP = 'DELETE' THEN
        UPDATE public.forum_replies SET upvotes = GREATEST(upvotes - 1, 0) WHERE id = OLD.reply_id;
        RETURN OLD;
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.maintain_forum_reply_upvote_count() IS 'Reply analogue of maintain_forum_post_upvote_count. Keeps forum_replies.upvotes in lockstep with the forum_reply_upvotes ledger. SECURITY DEFINER (empty search_path, fully-qualified references) so the upvoter can mutate the counter despite forum_replies RLS.';

/* ==========  ANTI-TAMPERING TRIGGER FUNCTIONS  ========== */

CREATE OR REPLACE FUNCTION internal.prevent_immutable_modifications()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.id IS DISTINCT FROM OLD.id THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Primary key modifications are strictly prohibited.';
        END IF;
        IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: created_at timestamp modifications are strictly prohibited.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.prevent_immutable_modifications() IS 'Hard-rejects any attempt to modify immutable tracking and identity columns (id, created_at) to ensure cryptographic audit integrity.';

CREATE OR REPLACE FUNCTION internal.prevent_educator_profile_modifications()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.educator_id IS DISTINCT FROM OLD.educator_id THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: educator_id (PK) modifications are strictly prohibited.';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: created_at timestamp modifications are strictly prohibited.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.prevent_educator_profile_modifications() IS 'Variant of prevent_immutable_modifications scoped to educator_profiles, which uses educator_id as its PK rather than the conventional id column. Locks both educator_id and created_at against post-insert mutation; the educator_profiles_update_self RLS WITH CHECK clause separately prevents row redirection.';

CREATE OR REPLACE FUNCTION internal.prevent_student_profile_modifications()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.student_id IS DISTINCT FROM OLD.student_id THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: student_id (PK) modifications are strictly prohibited.';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: created_at timestamp modifications are strictly prohibited.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.prevent_student_profile_modifications() IS 'Variant of prevent_immutable_modifications scoped to student_profiles (PK is student_id, not the conventional id column). Locks student_id and created_at against post-insert mutation; the student_profiles_update_self RLS WITH CHECK clause separately prevents row redirection.';

CREATE OR REPLACE FUNCTION internal.protect_profile_role()
RETURNS TRIGGER AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        IF NEW.role IS DISTINCT FROM OLD.role THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can modify user roles.';
        END IF;
        IF NEW.is_approved IS DISTINCT FROM OLD.is_approved THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can change approval status.';
        END IF;
        IF NEW.approved_by IS DISTINCT FROM OLD.approved_by OR NEW.approved_at IS DISTINCT FROM OLD.approved_at THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: Approval audit columns are admin-only.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_profile_role() IS 'Locks the role and approval columns (role, is_approved, approved_by, approved_at) against non-admin mutation. Admins flip is_approved via the approve_educator SECURITY DEFINER function, which bypasses this trigger only for that single column write.';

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

CREATE OR REPLACE FUNCTION internal.protect_forum_post_upvotes()
RETURNS TRIGGER AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF NEW.upvotes IS DISTINCT FROM OLD.upvotes AND NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Direct manipulation of upvote counts is prohibited. Insert into forum_post_upvotes instead.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_forum_post_upvotes() IS 'Hard-rejects direct UPDATEs to the denormalized forum_posts.upvotes column by non-admins. Legitimate increments and decrements flow through the forum_post_upvotes ledger and are detected via pg_trigger_depth().';

CREATE OR REPLACE FUNCTION internal.protect_forum_reply_upvotes()
RETURNS TRIGGER AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF NEW.upvotes IS DISTINCT FROM OLD.upvotes AND NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Direct manipulation of reply upvote counts is prohibited. Insert into forum_reply_upvotes instead.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_forum_reply_upvotes() IS 'Reply analogue of protect_forum_post_upvotes. Hard-rejects direct UPDATEs to the denormalized forum_replies.upvotes column by non-admins; legitimate changes flow through the forum_reply_upvotes ledger and are detected via pg_trigger_depth().';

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

CREATE OR REPLACE FUNCTION internal.validate_forum_post_video_class()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.video_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF NEW.video_id IS NOT DISTINCT FROM OLD.video_id
           AND NEW.class_id IS NOT DISTINCT FROM OLD.class_id THEN
            RETURN NEW;
        END IF;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.video_placements vp
        WHERE vp.video_id = NEW.video_id
          AND internal.placement_class_id(vp.topic_id, vp.subtopic_id) = NEW.class_id
    ) THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: forum_posts.video_id must reference a video placed in the same class as the post (post class %).', NEW.class_id;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE;
COMMENT ON FUNCTION internal.validate_forum_post_video_class() IS 'Closes the cross-class loophole left open by chk_forum_post_video_context under the video-library model: when a post references a video, that video must have a video_placements row (topic- or subtopic-level) resolving to the post''s class via internal.placement_class_id. CHECK constraints cannot reach across tables, hence the trigger. The UPDATE-path early-exit is wrapped in a nested IF (rather than a single conjoined expression) because PostgreSQL does not guarantee short-circuit evaluation, so OLD must only be referenced inside an explicit TG_OP = ''UPDATE'' branch.';

CREATE OR REPLACE FUNCTION internal.protect_placement_forum_lineage()
RETURNS TRIGGER AS $$
DECLARE
    v_old_class_id UUID;
    v_new_class_id UUID;
BEGIN
    IF NEW.topic_id IS NOT DISTINCT FROM OLD.topic_id
       AND NEW.subtopic_id IS NOT DISTINCT FROM OLD.subtopic_id THEN
        RETURN NEW;
    END IF;

    v_old_class_id := internal.placement_class_id(OLD.topic_id, OLD.subtopic_id);
    v_new_class_id := internal.placement_class_id(NEW.topic_id, NEW.subtopic_id);

    IF v_old_class_id IS DISTINCT FROM v_new_class_id
       AND EXISTS (
           SELECT 1 FROM public.forum_posts
           WHERE video_id = NEW.video_id AND class_id = v_old_class_id
       ) THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: Cannot move this placement to a different class while forum_posts in the original class reference the video. Move or delete the dependent video_qa posts first.';
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE;
COMMENT ON FUNCTION internal.protect_placement_forum_lineage() IS 'Library-model successor to protect_video_class_lineage. Fires when a placement is moved (its topic_id or subtopic_id parent changes) to a node in a different class: blocks the move while forum_posts in the original class still reference the video, preserving the forum_post -> video class invariant enforced by validate_forum_post_video_class. Class is resolved from whichever parent is set via internal.placement_class_id. Placement deletes (unplace) are handled by the application; cascade deletes from topic/subtopic/class removal garbage-collect the dependent posts via the videos FK.';

CREATE OR REPLACE FUNCTION internal.protect_subtopic_class_lineage()
RETURNS TRIGGER AS $$
DECLARE
    v_old_class_id UUID;
    v_new_class_id UUID;
BEGIN
    IF NEW.topic_id IS NOT DISTINCT FROM OLD.topic_id THEN
        RETURN NEW;
    END IF;

    SELECT class_id INTO v_old_class_id FROM public.topics WHERE id = OLD.topic_id;
    SELECT class_id INTO v_new_class_id FROM public.topics WHERE id = NEW.topic_id;

    IF v_old_class_id IS DISTINCT FROM v_new_class_id
       AND EXISTS (
           SELECT 1
           FROM public.forum_posts fp
           JOIN public.video_placements vp ON vp.video_id = fp.video_id
           WHERE vp.subtopic_id = NEW.id
       ) THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: Cannot reparent subtopic % to a topic in a different class while forum_posts reference videos placed within it. Move or delete the dependent video_qa posts first.', NEW.id;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE;
COMMENT ON FUNCTION internal.protect_subtopic_class_lineage() IS 'Mirrors protect_placement_forum_lineage one level up: blocks subtopic reparenting that would alter the class lineage of any video (resolved via video_placements) bound to a forum_post.';

CREATE OR REPLACE FUNCTION internal.protect_topic_class_lineage()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.class_id IS NOT DISTINCT FROM OLD.class_id THEN
        RETURN NEW;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.forum_posts fp
        JOIN public.video_placements vp ON vp.video_id = fp.video_id
        WHERE vp.topic_id = NEW.id
           OR vp.subtopic_id IN (SELECT id FROM public.subtopics WHERE topic_id = NEW.id)
    ) THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: Cannot move topic % to a different class while forum_posts reference videos placed within it. Move or delete the dependent video_qa posts first.', NEW.id;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE;
COMMENT ON FUNCTION internal.protect_topic_class_lineage() IS 'Top of the class-lineage protection chain: blocks topic reassignment that would alter the class of any video bound to a forum_post — whether the video is placed directly on the topic (vp.topic_id) or on one of its subtopics (vp.subtopic_id), under the polymorphic placement model.';

/* ==========  ACCESS PASS TRIGGER FUNCTIONS  ==========
   Anti-tampering and cross-table integrity for the Access Pass model
   (class_passes / class_pass_items / class_pass_holders + the pass_id
   columns on class_invites / announcements + class_enrollments.access_scope).
   The integrity validators are SECURITY DEFINER (empty search_path,
   fully-qualified) because they must read curriculum tables regardless of
   the acting user's RLS window; the column locks are plain trigger
   functions, mirroring prevent_student_profile_modifications. */

CREATE OR REPLACE FUNCTION internal.protect_enrollment_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: enrollment user_id modifications are strictly prohibited.';
    END IF;
    IF NEW.class_id IS DISTINCT FROM OLD.class_id THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: enrollment class_id modifications are strictly prohibited.';
    END IF;
    IF NEW.enrolled_at IS DISTINCT FROM OLD.enrolled_at THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: enrolled_at timestamp modifications are strictly prohibited.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_enrollment_columns() IS 'Locks the identity columns of class_enrollments (user_id, class_id, enrolled_at) against UPDATE now that the table carries its first UPDATE policy (enrollments_update_educator_or_admin, which exists so the class educator / admin can flip access_scope). Membership identity stays immutable — only access_scope is legitimately mutable. Plain trigger function, mirroring prevent_student_profile_modifications.';

CREATE OR REPLACE FUNCTION internal.prevent_pass_reparent()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.class_id IS DISTINCT FROM OLD.class_id THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: A pass cannot be moved to a different class.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.prevent_pass_reparent() IS 'Blocks moving a class_passes row between classes: a reparent would silently rescope every holder and every targeted announcement / invite that references the pass. Plain trigger function; class_id is set once at creation and never legitimately changes.';

CREATE OR REPLACE FUNCTION internal.validate_pass_item_class()
RETURNS TRIGGER AS $$
DECLARE
    v_class UUID;
BEGIN
    SELECT class_id INTO v_class FROM public.class_passes WHERE id = NEW.pass_id;

    IF NEW.topic_id IS NOT NULL THEN
        IF (SELECT class_id FROM public.topics WHERE id = NEW.topic_id) IS DISTINCT FROM v_class THEN
            RAISE EXCEPTION 'CONSTRAINT VIOLATION: pass item topic % does not belong to the pass''s class.', NEW.topic_id;
        END IF;
    ELSIF NEW.subtopic_id IS NOT NULL THEN
        IF (SELECT t.class_id
            FROM public.subtopics s
            JOIN public.topics t ON t.id = s.topic_id
            WHERE s.id = NEW.subtopic_id) IS DISTINCT FROM v_class THEN
            RAISE EXCEPTION 'CONSTRAINT VIOLATION: pass item subtopic % does not belong to the pass''s class.', NEW.subtopic_id;
        END IF;
    ELSIF NEW.video_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.video_placements vp
            WHERE vp.video_id = NEW.video_id
              AND internal.placement_class_id(vp.topic_id, vp.subtopic_id) = v_class
        ) THEN
            RAISE EXCEPTION 'CONSTRAINT VIOLATION: pass item video % is not placed in the pass''s class.', NEW.video_id;
        END IF;
    ELSIF NEW.resource_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.resource_placements rp
            WHERE rp.resource_id = NEW.resource_id
              AND internal.placement_class_id(rp.topic_id, rp.subtopic_id) = v_class
        ) THEN
            RAISE EXCEPTION 'CONSTRAINT VIOLATION: pass item note % is not placed in the pass''s class.', NEW.resource_id;
        END IF;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.validate_pass_item_class() IS 'Cross-table integrity for class_pass_items (a CHECK cannot reach across tables — same rationale as validate_forum_post_video_class): a topic / subtopic item must belong to the pass''s class, and a video / resource item must have at least one live placement resolving (via internal.placement_class_id) to that class. SECURITY DEFINER with empty search_path because admin-on-behalf inserts must validate cleanly regardless of the caller''s RLS window over the curriculum tables.';

CREATE OR REPLACE FUNCTION internal.validate_pass_holder_class()
RETURNS TRIGGER AS $$
BEGIN
    IF (SELECT class_id FROM public.class_passes WHERE id = NEW.pass_id) IS DISTINCT FROM NEW.class_id THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: pass % does not belong to class %.', NEW.pass_id, NEW.class_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.validate_pass_holder_class() IS 'Cross-table integrity for class_pass_holders: the held pass must belong to the holder row''s class. A mismatched row would grant nothing (every scope helper joins class_pass_holders.class_id), but the invariant keeps internal.holds_class_pass and the roster UI honest. SECURITY DEFINER, empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION internal.validate_invite_pass_class()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.pass_id IS NULL THEN
        RETURN NEW;
    END IF;
    IF (SELECT class_id FROM public.class_passes WHERE id = NEW.pass_id) IS DISTINCT FROM NEW.class_id THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: invite pass % does not belong to class %.', NEW.pass_id, NEW.class_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.validate_invite_pass_class() IS 'Cross-table integrity for class_invites.pass_id: a scoped invite must reference a pass of its own class (NULL = full-access invite, always valid). SECURITY DEFINER, empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION internal.validate_announcement_pass_class()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.pass_id IS NULL THEN
        RETURN NEW;
    END IF;
    IF (SELECT class_id FROM public.class_passes WHERE id = NEW.pass_id) IS DISTINCT FROM NEW.class_id THEN
        RAISE EXCEPTION 'CONSTRAINT VIOLATION: announcement pass % does not belong to class %.', NEW.pass_id, NEW.class_id;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.validate_announcement_pass_class() IS 'Cross-table integrity for announcements.pass_id: a targeted announcement must reference a pass of its own class (NULL = broadcast to the whole class, always valid). SECURITY DEFINER, empty search_path, fully-qualified references.';

/* ==========  RLS HELPER FUNCTIONS  ========== */

CREATE OR REPLACE FUNCTION internal.get_user_role()
RETURNS public.user_role AS $$
DECLARE
    v_role public.user_role;
    v_is_approved BOOLEAN;
BEGIN
    SELECT role, is_approved INTO v_role, v_is_approved
    FROM public.profiles
    WHERE id = (SELECT auth.uid());

    IF v_role IS NULL THEN
        RETURN 'student'::public.user_role;
    END IF;

    IF v_role = 'educator'::public.user_role AND v_is_approved = FALSE THEN
        RETURN 'student'::public.user_role;
    END IF;

    RETURN v_role;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.get_user_role() IS 'Returns the EFFECTIVE authorisation level of the calling user. Equal to profiles.role except that unapproved educators (role = educator AND is_approved = FALSE) collapse back to student, so every RLS policy can keep its single-column role check without separately worrying about approval state. SECURITY DEFINER (search_path empty, fully-qualified references) bypasses RLS on profiles and is STABLE for per-query caching.';

CREATE OR REPLACE FUNCTION internal.get_user_class_ids()
RETURNS SETOF UUID AS $$
BEGIN
    RETURN QUERY
        SELECT class_id FROM public.class_enrollments WHERE user_id = (SELECT auth.uid())
        UNION
        SELECT id FROM public.classes WHERE educator_id = (SELECT auth.uid());
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.get_user_class_ids() IS 'Calculates the authorization perimeter for class-bound resources, mapping a user to all enrolled or taught class IDs. Marked as STABLE for query optimization. search_path is empty and references are fully qualified to neutralize object-shadowing attacks against SECURITY DEFINER execution.';

CREATE OR REPLACE FUNCTION internal.is_class_educator(p_class_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.classes
        WHERE id = p_class_id AND educator_id = (SELECT auth.uid())
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.is_class_educator(UUID) IS 'Bypasses RLS to check if the current user is the educator of a given class, preventing infinite recursion loops. search_path is empty and references are fully qualified to neutralize object-shadowing attacks against SECURITY DEFINER execution.';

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

CREATE OR REPLACE FUNCTION internal.is_admin()
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = (SELECT auth.uid()) AND role = 'admin'::public.user_role
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.is_admin() IS 'Cheap boolean predicate for "is the caller an admin?". SECURITY DEFINER bypasses RLS on profiles, so policies can reference this without depending on cross-table policy interactions or get_user_role overhead.';

CREATE OR REPLACE FUNCTION internal.is_active_educator()
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = (SELECT auth.uid())
          AND role = 'educator'::public.user_role
          AND is_approved = TRUE
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.is_active_educator() IS 'Boolean predicate for "is the caller an APPROVED educator?". SECURITY DEFINER bypasses RLS on profiles. Unapproved educators return FALSE — matching the get_user_role downgrade convention but without coupling to enum identity.';

CREATE OR REPLACE FUNCTION internal.placement_class_id(p_topic_id UUID, p_subtopic_id UUID)
RETURNS UUID AS $$
DECLARE
    v_class_id UUID;
BEGIN
    IF p_topic_id IS NOT NULL THEN
        SELECT class_id INTO v_class_id FROM public.topics WHERE id = p_topic_id;
    ELSIF p_subtopic_id IS NOT NULL THEN
        SELECT t.class_id INTO v_class_id
        FROM public.subtopics s JOIN public.topics t ON t.id = s.topic_id
        WHERE s.id = p_subtopic_id;
    END IF;
    RETURN v_class_id;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.placement_class_id(UUID, UUID) IS 'Single source of truth for "which class does this placement belong to" under the polymorphic (topic XOR subtopic) placement model shared by video_placements and resource_placements. Returns the class id from whichever parent column is set (NULL if neither, which the XOR CHECK forbids). SECURITY DEFINER (empty search_path, fully-qualified) so RLS policies and lineage/validation triggers can resolve a placement to its class without reading topics/subtopics under RLS.';

CREATE OR REPLACE FUNCTION internal.owns_video(p_video_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.videos
        WHERE id = p_video_id AND owner_id = (SELECT auth.uid())
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.owns_video(UUID) IS 'Bypasses RLS to check whether the caller owns a library video. Used inside the video_placements policies to break the videos <-> video_placements RLS recursion: a direct EXISTS on videos there would re-trigger videos_select, which reads video_placements, which re-triggers this policy, looping (Postgres 42P17). SECURITY DEFINER with empty search_path and fully-qualified references neutralises object-shadowing.';

CREATE OR REPLACE FUNCTION internal.video_in_user_classes(p_video_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
        FROM public.video_placements vp
        WHERE vp.video_id = p_video_id
          AND (
            internal.placement_class_id(vp.topic_id, vp.subtopic_id) IN (SELECT internal.get_full_access_class_ids())
            OR internal.scoped_placement_access(vp.topic_id, vp.subtopic_id, vp.video_id, NULL)
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.video_in_user_classes(UUID) IS 'Bypasses RLS to check whether a library video is placed somewhere the caller may actually CONSUME it: either in a class where they hold full access (full enrollment or teaching, via internal.get_full_access_class_ids) or through an Access Pass grant covering that placement (internal.scoped_placement_access). Used by videos_select_authorized so the videos policy never reads video_placements under RLS — the other half of the fix that prevents the videos <-> video_placements policy recursion (Postgres 42P17) — and so every downstream consumer of the videos row (lesson page, token mint, continue-watching) inherits scope enforcement for free. SECURITY DEFINER with empty search_path and fully-qualified references neutralises object-shadowing.';

CREATE OR REPLACE FUNCTION internal.owns_resource(p_resource_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.resources
        WHERE id = p_resource_id AND owner_id = (SELECT auth.uid())
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.owns_resource(UUID) IS 'Bypasses RLS to check whether the caller owns a library note (resource). Used inside the resource_placements policies to break the resources <-> resource_placements RLS recursion (Postgres 42P17), mirroring internal.owns_video. SECURITY DEFINER with empty search_path and fully-qualified references neutralises object-shadowing.';

CREATE OR REPLACE FUNCTION internal.resource_in_user_classes(p_resource_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1
        FROM public.resource_placements rp
        WHERE rp.resource_id = p_resource_id
          AND (
            internal.placement_class_id(rp.topic_id, rp.subtopic_id) IN (SELECT internal.get_full_access_class_ids())
            OR internal.scoped_placement_access(rp.topic_id, rp.subtopic_id, NULL, rp.resource_id)
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.resource_in_user_classes(UUID) IS 'Bypasses RLS to check whether a library note is placed somewhere the caller may actually CONSUME it: either in a class where they hold full access (full enrollment or teaching, via internal.get_full_access_class_ids) or through an Access Pass grant covering that placement (internal.scoped_placement_access). Used by resources_select_authorized so the resources policy never reads resource_placements under RLS — mirrors internal.video_in_user_classes and prevents the resources <-> resource_placements recursion (Postgres 42P17). The /api/resources/[id]/download route inherits scope enforcement through this helper with zero code change.';

/* ==========  ACCESS PASS RLS HELPER FUNCTIONS  ==========
   The content-perimeter helpers for the Access Pass model. All SECURITY
   DEFINER (empty search_path, fully-qualified) so no curriculum <->
   class_pass_* policy recursion is possible (the 42P17 class of bug the
   schema already defends against with owns_video / video_in_user_classes).
   internal.get_user_class_ids stays UNCHANGED as the membership perimeter
   (forum, announcements, receipts, sidebar order, the class row itself);
   these helpers form the stricter CONTENT perimeter. */

CREATE OR REPLACE FUNCTION internal.get_full_access_class_ids()
RETURNS SETOF UUID AS $$
BEGIN
    RETURN QUERY
        SELECT class_id FROM public.class_enrollments
        WHERE user_id = (SELECT auth.uid()) AND access_scope = 'full'::public.enrollment_access
        UNION
        SELECT id FROM public.classes WHERE educator_id = (SELECT auth.uid());
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.get_full_access_class_ids() IS 'The CONTENT-perimeter twin of internal.get_user_class_ids: class ids where the caller holds a FULL enrollment (access_scope = full) or is the teaching educator. Scoped enrollments are excluded — their content visibility flows through the scoped_* helpers instead. Used by the curriculum select policies (topics / subtopics / placements) and the amended video_in_user_classes / resource_in_user_classes; the membership perimeter (forum, announcements, receipts, class row) deliberately stays on get_user_class_ids so scoped students remain full community members.';

CREATE OR REPLACE FUNCTION internal.scoped_topic_access(p_topic_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    v_class UUID;
BEGIN
    SELECT class_id INTO v_class FROM public.topics WHERE id = p_topic_id;
    IF v_class IS NULL THEN
        RETURN FALSE;
    END IF;
    RETURN EXISTS (
        SELECT 1
        FROM public.class_pass_holders h
        JOIN public.class_pass_items i ON i.pass_id = h.pass_id
        WHERE h.user_id = (SELECT auth.uid())
          AND h.class_id = v_class
          AND (
            i.topic_id = p_topic_id
            OR i.subtopic_id IN (SELECT id FROM public.subtopics WHERE topic_id = p_topic_id)
            OR (i.video_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.video_placements vp
                  WHERE vp.video_id = i.video_id
                    AND (vp.topic_id = p_topic_id
                         OR vp.subtopic_id IN (SELECT id FROM public.subtopics WHERE topic_id = p_topic_id))))
            OR (i.resource_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.resource_placements rp
                  WHERE rp.resource_id = i.resource_id
                    AND (rp.topic_id = p_topic_id
                         OR rp.subtopic_id IN (SELECT id FROM public.subtopics WHERE topic_id = p_topic_id))))
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.scoped_topic_access(UUID) IS 'Access Pass check for a topic row: TRUE when one of the caller''s held passes (in the topic''s class) grants the topic itself, a subtopic under it, or a video / note item placed within it — i.e. the topic is either granted or must be revealed as the ancestor of a granted item so the curriculum can render around it. SECURITY DEFINER, empty search_path; probes only the caller''s (tiny) grant set via indexed EXISTS.';

CREATE OR REPLACE FUNCTION internal.scoped_subtopic_access(p_subtopic_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    v_topic_id UUID;
    v_class UUID;
BEGIN
    SELECT s.topic_id, t.class_id INTO v_topic_id, v_class
    FROM public.subtopics s
    JOIN public.topics t ON t.id = s.topic_id
    WHERE s.id = p_subtopic_id;
    IF v_class IS NULL THEN
        RETURN FALSE;
    END IF;
    RETURN EXISTS (
        SELECT 1
        FROM public.class_pass_holders h
        JOIN public.class_pass_items i ON i.pass_id = h.pass_id
        WHERE h.user_id = (SELECT auth.uid())
          AND h.class_id = v_class
          AND (
            i.topic_id = v_topic_id
            OR i.subtopic_id = p_subtopic_id
            OR (i.video_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.video_placements vp
                  WHERE vp.video_id = i.video_id AND vp.subtopic_id = p_subtopic_id))
            OR (i.resource_id IS NOT NULL AND EXISTS (
                  SELECT 1 FROM public.resource_placements rp
                  WHERE rp.resource_id = i.resource_id AND rp.subtopic_id = p_subtopic_id))
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.scoped_subtopic_access(UUID) IS 'Access Pass check for a subtopic row: TRUE when one of the caller''s held passes grants the parent topic (a topic grant covers its whole subtree), the subtopic itself, or a video / note item placed on the subtopic (revealing it as the ancestor of a granted item). SECURITY DEFINER, empty search_path.';

CREATE OR REPLACE FUNCTION internal.scoped_placement_access(p_topic_id UUID, p_subtopic_id UUID, p_video_id UUID, p_resource_id UUID)
RETURNS BOOLEAN AS $$
DECLARE
    v_class UUID;
    v_parent_topic UUID;
BEGIN
    v_class := internal.placement_class_id(p_topic_id, p_subtopic_id);
    IF v_class IS NULL THEN
        RETURN FALSE;
    END IF;
    v_parent_topic := COALESCE(p_topic_id,
        (SELECT topic_id FROM public.subtopics WHERE id = p_subtopic_id));
    RETURN EXISTS (
        SELECT 1
        FROM public.class_pass_holders h
        JOIN public.class_pass_items i ON i.pass_id = h.pass_id
        WHERE h.user_id = (SELECT auth.uid())
          AND h.class_id = v_class
          AND (
            i.topic_id = v_parent_topic
            OR (p_subtopic_id IS NOT NULL AND i.subtopic_id = p_subtopic_id)
            OR (p_video_id IS NOT NULL AND i.video_id = p_video_id)
            OR (p_resource_id IS NOT NULL AND i.resource_id = p_resource_id)
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.scoped_placement_access(UUID, UUID, UUID, UUID) IS 'The single downward Access Pass check shared by both placement tables and by the amended video_in_user_classes / resource_in_user_classes: given a placement''s polymorphic parent (topic XOR subtopic) plus the placed item id, TRUE when one of the caller''s held passes grants the ancestor topic, the exact subtopic, or the library item itself. Item grants are keyed by library-item id (not placement id) so they survive drag-and-drop placement churn. SECURITY DEFINER, empty search_path, fully-qualified references.';

CREATE OR REPLACE FUNCTION internal.holds_class_pass(p_pass_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    RETURN EXISTS (
        SELECT 1 FROM public.class_pass_holders
        WHERE pass_id = p_pass_id AND user_id = (SELECT auth.uid())
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.holds_class_pass(UUID) IS 'TRUE when the caller holds the given pass (a class_pass_holders row exists; served by idx_class_pass_holders_pass_user). Used by the announcements select policy (targeted-audience gate) and the class_passes select policy (so a holder can read the name of a pass they hold). SECURITY DEFINER, empty search_path.';

CREATE OR REPLACE FUNCTION internal.pass_class_id(p_pass_id UUID)
RETURNS UUID AS $$
DECLARE
    v_class_id UUID;
BEGIN
    SELECT class_id INTO v_class_id FROM public.class_passes WHERE id = p_pass_id;
    RETURN v_class_id;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.pass_class_id(UUID) IS 'Resolves a pass to its class — the placement_class_id analogue for the Access Pass model — so the class_pass_items / class_pass_holders policies (and the pass-aware RPCs) never read class_passes under RLS (no recursion, no double policy evaluation). SECURITY DEFINER, empty search_path.';

CREATE OR REPLACE FUNCTION internal.video_visible_in_class(p_video_id UUID, p_class_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
    IF p_class_id IN (SELECT internal.get_full_access_class_ids()) THEN
        RETURN TRUE;
    END IF;
    RETURN EXISTS (
        SELECT 1 FROM public.video_placements vp
        WHERE vp.video_id = p_video_id
          AND internal.placement_class_id(vp.topic_id, vp.subtopic_id) = p_class_id
          AND internal.scoped_placement_access(vp.topic_id, vp.subtopic_id, vp.video_id, NULL)
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.video_visible_in_class(UUID, UUID) IS 'Class-scoped "can the caller consume this video IN THIS CLASS" — used by the four forum select policies to gate video_qa thread visibility, so a Q&A thread is visible only where the caller actually has the video. Distinct from the amended video_in_user_classes, which answers "in ANY of my classes": the forum needs the per-class answer so a video the student can see in a DIFFERENT class they hold full access to does not reveal THIS class''s Q&A. SECURITY DEFINER, empty search_path, fully-qualified references.';

/* ==========  PUBLIC RPC FUNCTIONS  ========== */
/* RPCs deliberately live in the public schema so PostgREST can expose them
   to the authenticated client. Internal helpers and trigger functions live
   in the internal schema (above) and are never exposed via the Data API. */

CREATE OR REPLACE FUNCTION public.approve_educator(p_user_id UUID)
RETURNS VOID AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can approve educators.';
    END IF;

    UPDATE public.profiles
    SET is_approved = TRUE,
        approved_by = (SELECT auth.uid()),
        approved_at = NOW()
    WHERE id = p_user_id
      AND role = 'educator'::public.user_role
      AND is_approved = FALSE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'User % is not a pending educator.', p_user_id;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.approve_educator(UUID) IS 'Flips is_approved on the target educator profile and stamps the audit columns (approved_by / approved_at). SECURITY DEFINER (search_path empty, fully-qualified references) bypasses the protect_profile_role trigger; the function itself enforces the admin-only caller check.';

REVOKE EXECUTE ON FUNCTION public.approve_educator(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.approve_educator(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.enroll_in_free_class(p_class_id UUID)
RETURNS VOID AS $$
DECLARE
    v_price INTEGER;
    v_published BOOLEAN;
    v_educator_id UUID;
BEGIN
    IF (SELECT auth.uid()) IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Must be signed in to enrol.';
    END IF;

    SELECT price_cents, is_published, educator_id
    INTO v_price, v_published, v_educator_id
    FROM public.classes WHERE id = p_class_id;

    IF v_price IS NULL THEN
        RAISE EXCEPTION 'Class % not found.', p_class_id;
    END IF;
    IF v_published IS NOT TRUE THEN
        RAISE EXCEPTION 'Class % is not currently open for enrolment.', p_class_id;
    END IF;
    IF v_price <> 0 THEN
        RAISE EXCEPTION 'Class % is paid; use the checkout flow.', p_class_id;
    END IF;
    IF v_educator_id = (SELECT auth.uid()) THEN
        RAISE EXCEPTION 'You teach this class — you cannot enrol as a student.';
    END IF;

    INSERT INTO public.class_enrollments (user_id, class_id)
    VALUES ((SELECT auth.uid()), p_class_id)
    ON CONFLICT (user_id, class_id) DO NOTHING;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.enroll_in_free_class(UUID) IS 'Self-enrolment path for free classes (price_cents = 0) only. SECURITY DEFINER bypasses the admin/educator-only insert policy on class_enrollments. Validates that the class exists, is published, and is genuinely free; paid classes must go through the Stripe checkout webhook.';

REVOKE EXECUTE ON FUNCTION public.enroll_in_free_class(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.enroll_in_free_class(UUID) TO authenticated;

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

REVOKE EXECUTE ON FUNCTION public.get_class_invite_preview(TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_class_invite_preview(TEXT) TO anon, authenticated;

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

REVOKE EXECUTE ON FUNCTION public.redeem_class_invite(TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.redeem_class_invite(TEXT) TO authenticated;

CREATE OR REPLACE FUNCTION public.consume_own_setup_tokens()
RETURNS void AS $$
BEGIN
    UPDATE public.student_setup_tokens
    SET consumed_at = NOW()
    WHERE user_id = (SELECT auth.uid())
      AND consumed_at IS NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.consume_own_setup_tokens() IS 'Hard-consumes every outstanding setup link for the CALLER''s own account, called by the set-password form the moment first-password setup completes. Self-scoped by auth.uid() — a student can only spend their own tokens — and idempotent (only NULL consumed_at rows are stamped). Consuming ALL of the user''s tokens is deliberate: once they hold their own password, every setup link to that account must die. SECURITY DEFINER is required because student_setup_tokens has no authenticated write policy (writes are otherwise service-role only); this RPC is the single sanctioned, narrowly-scoped exception. Belt-and-braces alongside profiles.must_change_password: the /welcome route rejects a non-NULL consumed_at independently of the owner-clearable flag.';

REVOKE EXECUTE ON FUNCTION public.consume_own_setup_tokens() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.consume_own_setup_tokens() TO authenticated;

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

REVOKE EXECUTE ON FUNCTION public.educator_enroll_student_by_email(UUID, TEXT, UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.educator_enroll_student_by_email(UUID, TEXT, UUID) TO authenticated;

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

CREATE OR REPLACE FUNCTION public.educator_move_student(p_student_id UUID, p_from_class_id UUID, p_to_class_id UUID)
RETURNS TEXT
AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to manage the roster.';
    END IF;

    IF p_from_class_id = p_to_class_id THEN
        RAISE EXCEPTION 'Pick a different destination class.';
    END IF;

    IF NOT (
        (SELECT internal.is_admin())
        OR (
            (SELECT internal.is_class_educator(p_from_class_id))
            AND (SELECT internal.is_class_educator(p_to_class_id))
        )
    ) THEN
        RAISE EXCEPTION 'You must own both classes to move a student between them.';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM public.class_enrollments
        WHERE user_id = p_student_id AND class_id = p_from_class_id
    ) THEN
        RETURN 'not_in_source';
    END IF;

    INSERT INTO public.class_enrollments (user_id, class_id)
    VALUES (p_student_id, p_to_class_id)
    ON CONFLICT (user_id, class_id) DO NOTHING;

    DELETE FROM public.class_enrollments
    WHERE user_id = p_student_id AND class_id = p_from_class_id;

    RETURN 'moved';
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.educator_move_student(UUID, UUID, UUID) IS 'Atomically moves a student from one of the caller''s classes to another. Authorizes the caller as admin OR the educator of BOTH classes (a true EXCEPTION otherwise). The whole body runs in one transaction, so the dest INSERT (ON CONFLICT DO NOTHING) and source DELETE either both apply or neither does — the student is never left in both classes or in neither, unlike a two-round-trip insert+delete from the client. Returns not_in_source when the student is not enrolled in the source class (so Move never silently becomes an enroll of a stale/forged id), else moved. Does NOT touch user_video_progress (keyed by user+video), so progress survives the move.';

REVOKE EXECUTE ON FUNCTION public.educator_move_student(UUID, UUID, UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.educator_move_student(UUID, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_class_student_detail(p_class_id UUID, p_student_id UUID)
RETURNS TABLE (
    student_id UUID,
    first_name TEXT,
    last_name TEXT,
    display_name TEXT,
    avatar_url TEXT,
    whatsapp_number TEXT,
    school TEXT,
    school_year TEXT,
    target_grade TEXT,
    account_created_at TIMESTAMPTZ,
    enrolled_at TIMESTAMPTZ,
    access_scope public.enrollment_access,
    enrolled_class_count INTEGER
) AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH REQUIRED: Sign in to view student details.';
    END IF;

    IF NOT ((SELECT internal.is_admin()) OR (SELECT internal.is_class_educator(p_class_id))) THEN
        RAISE EXCEPTION 'Only the class educator or an admin may view student details.';
    END IF;

    RETURN QUERY
    SELECT
        p.id,
        p.first_name,
        p.last_name,
        p.display_name,
        p.avatar_url,
        sp.whatsapp_number,
        sp.school,
        sp.school_year,
        sp.target_grade,
        p.created_at,
        ce.enrolled_at,
        ce.access_scope,
        (SELECT COUNT(*)::INTEGER FROM public.class_enrollments c2 WHERE c2.user_id = p.id)
    FROM public.class_enrollments ce
    JOIN public.profiles p ON p.id = ce.user_id
    LEFT JOIN public.student_profiles sp ON sp.student_id = p.id
    WHERE ce.class_id = p_class_id
      AND ce.user_id = p_student_id
      AND p.role = 'student'::public.user_role;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_class_student_detail(UUID, UUID) IS 'Educator/admin read boundary for one enrolled student''s profile: the caller must be an admin OR the educator of p_class_id, AND the target must be a student currently enrolled in that exact class (zero rows otherwise — an educator can never probe arbitrary accounts). Returns profile identity + the student_profiles enrolment fields (whatsapp / school / school year / target grade), the platform join date, this class''s enrolled_at + access_scope, and an identity-free count of the student''s total enrollments. Deliberately NO email column (matching the educator_enroll_student_by_email no-oracle design) and no other-class identities. The WHERE clause plus the column list ARE the boundary; base-table RLS on student_profiles stays self-or-admin.';

REVOKE EXECUTE ON FUNCTION public.get_class_student_detail(UUID, UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_class_student_detail(UUID, UUID) TO authenticated;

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

/* ==========  EDUCATOR PUBLIC PROFILE  ==========
   Trigger functions, the tier helper, and the public / admin RPCs backing the educator public
   profile feature. The two trigger functions are PLAIN (no SECURITY DEFINER, no search_path pin),
   mirroring maintain_class_published_at and protect_profile_role. */

CREATE OR REPLACE FUNCTION internal.maintain_educator_profile_published_at()
RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.is_published = TRUE AND NEW.published_at IS NULL THEN
            NEW.published_at = NOW();
        ELSIF NEW.is_published = FALSE THEN
            NEW.published_at = NULL;
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.is_published = TRUE AND OLD.is_published = FALSE THEN
        NEW.published_at = NOW();
    ELSIF NEW.is_published = FALSE AND OLD.is_published = TRUE THEN
        NEW.published_at = NULL;
    ELSIF NEW.is_published = OLD.is_published THEN
        NEW.published_at = OLD.published_at;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.maintain_educator_profile_published_at() IS 'Drives educator_profiles.published_at deterministically from is_published transitions: stamps NOW() on publish, clears on unpublish, ignores any caller-supplied value when unchanged. Structural copy of maintain_class_published_at; plain trigger function (no SECURITY DEFINER, no search_path pin) by design.';

CREATE OR REPLACE FUNCTION internal.protect_educator_admin_fields()
RETURNS TRIGGER AS $$
BEGIN
    IF internal.is_admin() THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        /* The educator self-insert policy (educator_profiles_insert_self) does NOT restrict columns,
           so a direct client INSERT could otherwise self-grant verification / a premium tier / a
           vanity slug. Coerce every admin-controlled column to its safe default on a non-admin
           insert — the BEFORE UPDATE branch below never sees INSERTs. */
        NEW.is_verified = FALSE;
        NEW.verified_by = NULL;
        NEW.verified_at = NULL;
        NEW.tier = 'basic'::public.educator_tier;
        NEW.slug = NULL;
        NEW.review_count = 0;
        NEW.rating_sum = 0;
        RETURN NEW;
    END IF;

    IF NEW.is_verified IS DISTINCT FROM OLD.is_verified THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can change verification status.';
    END IF;
    IF NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.verified_at IS DISTINCT FROM OLD.verified_at THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Verification audit columns are admin-only.';
    END IF;
    IF NEW.tier IS DISTINCT FROM OLD.tier THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can change an educator''s tier.';
    END IF;
    IF NEW.slug IS DISTINCT FROM OLD.slug THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: The vanity slug is not user-settable yet.';
    END IF;

    /* review_count / rating_sum are trigger-maintained (internal.maintain_educator_review_stats),
       not user-settable. The maintenance write arrives at pg_trigger_depth() = 2, so guard the lock
       to depth 1 — a direct user UPDATE is blocked, the nested aggregate write passes through. */
    IF pg_trigger_depth() <= 1 THEN
        IF NEW.review_count IS DISTINCT FROM OLD.review_count THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: review_count is maintained by trigger, not user-settable.';
        END IF;
        IF NEW.rating_sum IS DISTINCT FROM OLD.rating_sum THEN
            RAISE EXCEPTION 'SECURITY VIOLATION: rating_sum is maintained by trigger, not user-settable.';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
COMMENT ON FUNCTION internal.protect_educator_admin_fields() IS 'Locks the admin-controlled educator_profiles columns (is_verified, verified_by, verified_at, tier, slug) and the trigger-maintained aggregate columns (review_count, rating_sum) against non-admin mutation on BOTH insert and update, mirroring protect_profile_role. On a non-admin INSERT the columns are coerced to safe defaults (the educator self-insert RLS policy does not restrict columns, so a direct client insert would otherwise self-grant them); on UPDATE any change RAISEs. The review_count / rating_sum checks are guarded to pg_trigger_depth() <= 1 so internal.maintain_educator_review_stats (which writes them from a nested AFTER trigger at depth 2) is not rejected. Admins set the verified / tier columns via the set_educator_verified / set_educator_tier RPCs; those writes pass because internal.is_admin() — read from the preserved auth.uid() — is true even inside the SECURITY DEFINER functions. Plain trigger function (no SECURITY DEFINER, no search_path pin).';

CREATE OR REPLACE FUNCTION internal.get_educator_tier(p_educator_id UUID)
RETURNS public.educator_tier AS $$
DECLARE
    v_tier public.educator_tier;
BEGIN
    SELECT tier INTO v_tier FROM public.educator_profiles WHERE educator_id = p_educator_id;
    RETURN COALESCE(v_tier, 'basic'::public.educator_tier);
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.get_educator_tier(UUID) IS 'Single source of truth for an educator''s commercial tier, defaulting to basic when no row exists. SECURITY DEFINER (empty search_path, fully-qualified) so an RLS policy or RPC can read it without a profiles round-trip.';

CREATE OR REPLACE FUNCTION internal.maintain_educator_review_stats()
RETURNS TRIGGER AS $$
DECLARE
    v_educator UUID;
BEGIN
    v_educator := COALESCE(NEW.educator_id, OLD.educator_id);

    UPDATE public.educator_profiles ep
    SET review_count = agg.cnt,
        rating_sum   = agg.total
    FROM (
        SELECT
            COUNT(*)::INTEGER AS cnt,
            COALESCE(SUM(rating), 0)::INTEGER AS total
        FROM public.educator_reviews r
        WHERE r.educator_id = v_educator
          AND r.is_visible = TRUE
    ) AS agg
    WHERE ep.educator_id = v_educator;

    RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION internal.maintain_educator_review_stats() IS 'AFTER trigger on educator_reviews (insert / update / delete). Recomputes educator_profiles.review_count and rating_sum from the VISIBLE reviews of the affected educator, so visibility flips and deletes stay consistent. SECURITY DEFINER + empty search_path so it can write a row the acting user does not own despite FORCE RLS. No-ops when the educator_profiles row does not exist yet (an approved educator who never built a profile) — recomputed on the next write once the row exists. Imported-inclusive in v1; the future verified-only directory-card aggregate would use separate columns (see plans/educator-reviews.md section 8). The nested educator_profiles UPDATE arrives at pg_trigger_depth() = 2, which protect_educator_admin_fields allows for these two columns.';

CREATE OR REPLACE FUNCTION public.get_public_educator_profile(p_educator_id UUID)
RETURNS TABLE (
    educator_id UUID,
    first_name TEXT,
    last_name TEXT,
    display_name TEXT,
    avatar_url TEXT,
    role_label TEXT,
    headline TEXT,
    hourly_rate_cents INTEGER,
    subject_tags TEXT[],
    profile_doc JSONB,
    is_verified BOOLEAN,
    tier public.educator_tier,
    published_at TIMESTAMPTZ
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        ep.educator_id, p.first_name, p.last_name, p.display_name,
        ep.avatar_url, ep.role_label, ep.headline, ep.hourly_rate_cents,
        ep.subject_tags, ep.profile_doc, ep.is_verified, ep.tier, ep.published_at
    FROM public.educator_profiles ep
    JOIN public.profiles p ON p.id = ep.educator_id
    WHERE ep.educator_id = p_educator_id
      AND ep.is_published = TRUE
      AND (
        (p.role = 'educator'::public.user_role AND p.is_approved = TRUE)
        OR p.role = 'admin'::public.user_role
      );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_public_educator_profile(UUID) IS 'Public read boundary for an educator''s profile: returns ONLY public-safe columns (no whatsapp / gender / application / audit fields) and ONLY for published profiles owned by an approved educator OR an admin (admins are tutors-with-extra-perms, so they are treated as educators for the public profile boundary; the admin role itself is never returned). The WHERE clause plus the column list ARE the access boundary. Does not widen profiles_public.';

REVOKE EXECUTE ON FUNCTION public.get_public_educator_profile(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_public_educator_profile(UUID) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.published_educator_ids(p_ids UUID[])
RETURNS UUID[] AS $$
BEGIN
    RETURN (
        SELECT COALESCE(array_agg(ep.educator_id), '{}')
        FROM public.educator_profiles ep
        JOIN public.profiles p ON p.id = ep.educator_id
        WHERE ep.educator_id = ANY(p_ids)
          AND ep.is_published = TRUE
          AND (
            (p.role = 'educator'::public.user_role AND p.is_approved = TRUE)
            OR p.role = 'admin'::public.user_role
          )
    );
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.published_educator_ids(UUID[]) IS 'Given a set of educator ids, returns the subset that have a PUBLIC profile (published + approved educator). Lets the marketplace / feeds gate links to /educators/[id] so they never dead-end on an unpublished profile. Returns only ids that are already publicly viewable via get_public_educator_profile, so it leaks nothing beyond that boundary.';

REVOKE EXECUTE ON FUNCTION public.published_educator_ids(UUID[]) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.published_educator_ids(UUID[]) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_published_educators(p_limit INTEGER DEFAULT 24, p_subject TEXT DEFAULT NULL)
RETURNS TABLE (
    educator_id UUID,
    first_name TEXT,
    last_name TEXT,
    display_name TEXT,
    avatar_url TEXT,
    role_label TEXT,
    headline TEXT,
    hourly_rate_cents INTEGER,
    subject_tags TEXT[],
    is_verified BOOLEAN,
    tier public.educator_tier,
    published_at TIMESTAMPTZ
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        ep.educator_id, p.first_name, p.last_name, p.display_name,
        ep.avatar_url, ep.role_label, ep.headline, ep.hourly_rate_cents,
        ep.subject_tags, ep.is_verified, ep.tier, ep.published_at
    FROM public.educator_profiles ep
    JOIN public.profiles p ON p.id = ep.educator_id
    WHERE ep.is_published = TRUE
      AND (
        (p.role = 'educator'::public.user_role AND p.is_approved = TRUE)
        OR p.role = 'admin'::public.user_role
      )
      AND (p_subject IS NULL OR ep.subject_tags @> ARRAY[p_subject])
    ORDER BY (ep.tier = 'premium'::public.educator_tier) DESC, ep.is_verified DESC, ep.published_at DESC NULLS LAST
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 24), 60));
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.list_published_educators(INTEGER, TEXT) IS 'Lists PUBLIC educator profiles (published + approved educators, plus admins) for the marketplace surfaces (homepage featured rack + /educators directory). Same access boundary as get_public_educator_profile / published_educator_ids, exposed in bulk. Optional p_subject filters by an exact subject_tag (array containment); p_limit is clamped 1..60. Premium-first, then verified, then most-recently-published (premium educators get marketplace prominence). SECURITY DEFINER (empty search_path, fully-qualified) so anon can read it without per-row RLS on educator_profiles.';

REVOKE EXECUTE ON FUNCTION public.list_published_educators(INTEGER, TEXT) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.list_published_educators(INTEGER, TEXT) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_educator_verified(p_educator_id UUID, p_verified BOOLEAN)
RETURNS VOID AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can verify educators.';
    END IF;

    UPDATE public.educator_profiles
    SET is_verified = p_verified,
        verified_by = CASE WHEN p_verified THEN (SELECT auth.uid()) ELSE NULL END,
        verified_at = CASE WHEN p_verified THEN NOW() ELSE NULL END
    WHERE educator_id = p_educator_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Educator profile % not found.', p_educator_id;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.set_educator_verified(UUID, BOOLEAN) IS 'Admin-only: flips is_verified and stamps / clears the verified_by and verified_at audit columns. SECURITY DEFINER bypasses protect_educator_admin_fields; the function enforces the admin check itself. Mirrors approve_educator.';

REVOKE EXECUTE ON FUNCTION public.set_educator_verified(UUID, BOOLEAN) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.set_educator_verified(UUID, BOOLEAN) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_educator_tier(p_educator_id UUID, p_tier public.educator_tier)
RETURNS VOID AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can set educator tiers.';
    END IF;

    UPDATE public.educator_profiles SET tier = p_tier WHERE educator_id = p_educator_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Educator profile % not found.', p_educator_id;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.set_educator_tier(UUID, public.educator_tier) IS 'Admin-only: sets an educator''s commercial tier. SECURITY DEFINER bypasses protect_educator_admin_fields; the function enforces the admin check itself. Mirrors approve_educator.';

REVOKE EXECUTE ON FUNCTION public.set_educator_tier(UUID, public.educator_tier) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.set_educator_tier(UUID, public.educator_tier) TO authenticated;

/* ==========  EDUCATOR REVIEWS  ==========
   Public read boundary + admin moderation for the educator_reviews table. Mirrors the educator
   public-profile RPCs: SECURITY DEFINER, empty search_path, fully-qualified, the WHERE clause and
   column list ARE the access boundary. */

CREATE OR REPLACE FUNCTION public.get_public_educator_reviews(p_educator_id UUID)
RETURNS TABLE (
    id UUID,
    rating SMALLINT,
    comment TEXT,
    reviewer_first_name TEXT,
    reviewer_last_name TEXT,
    reviewer_school TEXT,
    reviewer_image_url TEXT,
    source public.review_source,
    created_at TIMESTAMPTZ
) AS $$
BEGIN
    RETURN QUERY
    SELECT
        r.id, r.rating, r.comment,
        r.reviewer_first_name, r.reviewer_last_name, r.reviewer_school,
        r.reviewer_image_url, r.source, r.created_at
    FROM public.educator_reviews r
    JOIN public.educator_profiles ep ON ep.educator_id = r.educator_id
    JOIN public.profiles p ON p.id = ep.educator_id
    WHERE r.educator_id = p_educator_id
      AND r.is_visible = TRUE
      AND ep.is_published = TRUE
      AND (
        (p.role = 'educator'::public.user_role AND p.is_approved = TRUE)
        OR p.role = 'admin'::public.user_role
      )
    ORDER BY r.created_at DESC;
END;
$$ LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.get_public_educator_reviews(UUID) IS 'Public read boundary for an educator''s reviews: returns ONLY visible reviews of a published, approved educator (or admin). Same anon access pattern as get_public_educator_profile; the WHERE clause plus the column list ARE the boundary. Reviewer identity comes from the denormalized reviewer_* columns (imported reviews). When the verified path ships, verified rows would join profiles_public for live student identity. Does not widen profiles_public.';

REVOKE EXECUTE ON FUNCTION public.get_public_educator_reviews(UUID) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_public_educator_reviews(UUID) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.set_review_visibility(p_review_id UUID, p_visible BOOLEAN)
RETURNS VOID AS $$
BEGIN
    IF NOT internal.is_admin() THEN
        RAISE EXCEPTION 'SECURITY VIOLATION: Only admins can moderate reviews.';
    END IF;

    UPDATE public.educator_reviews SET is_visible = p_visible WHERE id = p_review_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Review % not found.', p_review_id;
    END IF;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = '';
COMMENT ON FUNCTION public.set_review_visibility(UUID, BOOLEAN) IS 'Admin-only: toggles a review''s is_visible flag. The AFTER UPDATE maintenance trigger recomputes the educator''s review_count / rating_sum, so hidden reviews drop out of the aggregate. Mirrors set_educator_verified.';

REVOKE EXECUTE ON FUNCTION public.set_review_visibility(UUID, BOOLEAN) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.set_review_visibility(UUID, BOOLEAN) TO authenticated;
