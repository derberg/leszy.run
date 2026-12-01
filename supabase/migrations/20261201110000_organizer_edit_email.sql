-- „Popraw e-mail” in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §5).
--
-- organizer_edit_email corrects an address somebody else typed, so nobody's login changes:
--   * an added adult's own address (role adult, no profile_id): registrations.email and the
--     participant's email;
--   * a named parent's address on a child's entry (guardian_named, no guardian_profile_id, the
--     guardian never deleted the account): registrations.guardian_email only (the child has no
--     address and its participant carries none).
-- Every other entry is `not_editable` (self, a captain, an address behind an account, an erased
-- row). The role is the one registrationRole (group.js) and the v_child rules use: never the birth
-- date. Allowed whatever the consent state and after closes_at, until 00:00 Warsaw on event_date
-- (registration_refund_cutoff): consent can still be given after close.
--
-- `duplicate` applies to the runner's own address only, as the live-entry index
-- registrations_event_email_live_key does: one person, one start. A parent may have several
-- children in the event, so a guardian_email is never compared.
--
-- When a live profile already uses the new address it is linked as registration links it
-- (profile_id for the adult, guardian_profile_id for the parent): the entry shows in that
-- person's „Moje zapisy” and stops being editable here.
--
-- participants.email is written only before closes_at: from close on the host owns that row.
--
-- Lock order (CLAUDE.md, „the one list”): registration_settings FOR SHARE → registrations →
-- participants. The edge function (organizer-entry-action `edit_email`) checks the address
-- (isValidEmail, a retired address), writes organizer_actions `entry_email_changed` with ids only,
-- clears SendGrid suppressions and re-sends the open consent request / failed mails.
--
-- Raises: not_found, not_live, not_editable, race_day, duplicate, invalid_email.
-- → { field: 'email' | 'guardian_email', linkedProfile: uuid | null }

CREATE FUNCTION public.organizer_edit_email(p_registration uuid, p_email text, p_actor uuid) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  r         public.registrations%ROWTYPE;
  v_date    date;
  v_closes  timestamptz;
  v_email   text := lower(btrim(coalesce(p_email, '')));
  v_child   boolean;
  v_adult   boolean;
  v_field   text;
  v_profile uuid;
BEGIN
  -- A backstop only: isValidEmail (_shared/registration/emailAddress.js) in the edge function is the
  -- authority on what an address is; this refuses only what is plainly not one.
  IF v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' OR char_length(v_email) > 254 THEN
    RAISE EXCEPTION 'invalid_email';
  END IF;

  SELECT * INTO r FROM public.registrations WHERE id = p_registration;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT rs.event_date, rs.closes_at INTO v_date, v_closes FROM public.registration_settings rs WHERE rs.event_id = r.event_id FOR SHARE;
  SELECT * INTO r FROM public.registrations WHERE id = p_registration FOR UPDATE;
  IF r.participant_id IS NOT NULL THEN
    PERFORM 1 FROM public.participants WHERE id = r.participant_id FOR UPDATE;
  END IF;

  IF r.status NOT IN ('pending_payment', 'confirmed') THEN
    RAISE EXCEPTION 'not_live';
  END IF;

  -- registrationRole (group.js): a child by its guardian markers, an added adult by who registered
  -- it or by the consent it awaits, everybody else 'self'.
  v_child := r.guardian_named OR r.guardian_name IS NOT NULL OR r.guardian_profile_id IS NOT NULL
             OR r.guardian_removed_at IS NOT NULL;
  v_adult := NOT v_child
             AND ((r.registered_by_profile_id IS NOT NULL AND r.profile_id IS DISTINCT FROM r.registered_by_profile_id)
                  OR r.consent_state IN ('awaiting', 'office'));
  IF v_adult AND r.profile_id IS NULL AND r.email IS NOT NULL THEN
    v_field := 'email';
  ELSIF v_child AND r.guardian_named AND r.guardian_profile_id IS NULL AND r.guardian_removed_at IS NULL
        AND r.guardian_email IS NOT NULL THEN
    v_field := 'guardian_email';
  ELSE
    RAISE EXCEPTION 'not_editable';
  END IF;

  IF v_date IS NULL OR now() >= public.registration_refund_cutoff(v_date) THEN
    RAISE EXCEPTION 'race_day';
  END IF;

  IF v_field = 'email' AND EXISTS (
       SELECT 1 FROM public.registrations o
        WHERE o.event_id = r.event_id AND o.id <> r.id
          AND o.status IN ('pending_payment', 'confirmed')
          AND lower(o.email) = v_email) THEN
    RAISE EXCEPTION 'duplicate';
  END IF;

  SELECT p.id INTO v_profile FROM public.profiles p
   WHERE lower(btrim(p.email)) = v_email AND p.deleted_at IS NULL
   ORDER BY p.created_at, p.id
   LIMIT 1;

  BEGIN
    IF v_field = 'email' THEN
      UPDATE public.registrations
         SET email = v_email, profile_id = v_profile, updated_at = now()
       WHERE id = r.id;
      -- From closes_at the timing host owns the participant row (§14.3): only the entry changes.
      IF r.participant_id IS NOT NULL AND v_closes IS NOT NULL AND clock_timestamp() < v_closes THEN
        UPDATE public.participants SET email = v_email, updated_at = now() WHERE id = r.participant_id;
      END IF;
    ELSE
      UPDATE public.registrations
         SET guardian_email = v_email, guardian_profile_id = v_profile, updated_at = now()
       WHERE id = r.id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    -- A concurrent registration took the address between the check and the update.
    RAISE EXCEPTION 'duplicate';
  END;

  RETURN jsonb_build_object('field', v_field, 'linkedProfile', v_profile);
END $$;
REVOKE ALL ON FUNCTION public.organizer_edit_email(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.organizer_edit_email(uuid, text, uuid) TO service_role;
