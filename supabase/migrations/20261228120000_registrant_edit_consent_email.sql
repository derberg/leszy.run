-- „Popraw adres e-mail” for the person who registered somebody else (2026-12-28): an added adult, or a
-- team's child whose named parent has not answered, is hidden on the start list until they accept the
-- regulamin from an e-mailed link. A mistyped address leaves them hidden for good, and until now only the
-- organizer could correct it, and only after a reported bounce (organizer_edit_email).
--
-- registrant_edit_consent_email is that correction by the registrant (the edge function
-- edit-consent-email):
--   * only their own sign-up: registered_by_profile_id is the actor, and never an entry an organizer
--     transfer created (organizer_transfer stores the acting organizer there, M-4). Else not_found;
--   * only while the entry is confirmed and awaiting, with a link not used or expired. Else not_awaiting;
--   * never the actor's own address (own_address): they would accept in the other person's name.
-- The rest is organizer_edit_email's own rules, called inside: which column holds the address, never
-- one behind an account (not_editable), race day, duplicate, the participant row, the profile link.
--
-- The same transaction kills the old link: the request gets the hash of a random value nobody holds, so
-- whoever received the wrong mail cannot open it even when the new e-mail then fails. emailed_at and
-- resend_claimed_at go back to NULL, because nobody at the new address has had a mail yet: when the
-- function's own send fails, registration-jobs re-sends it once (claim_consent_resends, after 10 min).
--
-- Audit: one registration_changes row, kind 'data', fields {email} or {guardianEmail}: never an address.
--
-- Lock order (the one list): registration_settings FOR SHARE → registrations → participants →
-- consent_requests.
--
-- Raises: not_found, not_awaiting, own_address, and organizer_edit_email's not_live, not_editable,
-- race_day, duplicate, invalid_email. → { field: 'email' | 'guardian_email' }

CREATE FUNCTION public.registrant_edit_consent_email(p_registration uuid, p_email text, p_actor uuid) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  r       public.registrations%ROWTYPE;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_field text;
BEGIN
  SELECT * INTO r FROM public.registrations WHERE id = p_registration;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM 1 FROM public.registration_settings rs WHERE rs.event_id = r.event_id FOR SHARE;
  SELECT * INTO r FROM public.registrations WHERE id = p_registration FOR UPDATE;

  IF p_actor IS NULL OR r.registered_by_profile_id IS DISTINCT FROM p_actor
     OR EXISTS (SELECT 1 FROM public.transfers t WHERE t.new_registration_id = r.id AND t.kind = 'organizer') THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'confirmed' OR r.consent_state IS DISTINCT FROM 'awaiting'
     OR EXISTS (SELECT 1 FROM public.consent_requests cr
                 WHERE cr.registration_id = r.id AND (cr.used_at IS NOT NULL OR cr.expires_at <= now())) THEN
    RAISE EXCEPTION 'not_awaiting';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_actor AND lower(btrim(p.email)) = v_email) THEN
    RAISE EXCEPTION 'own_address';
  END IF;

  v_field := public.organizer_edit_email(p_registration, v_email, p_actor) ->> 'field';

  UPDATE public.consent_requests cr
     SET token_hash = encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex'),
         last_reminded_at = now(), emailed_at = NULL, resend_claimed_at = NULL
   WHERE cr.registration_id = r.id;

  INSERT INTO public.registration_changes (registration_id, actor_profile_id, kind, fields)
  VALUES (r.id, p_actor, 'data', ARRAY[CASE v_field WHEN 'guardian_email' THEN 'guardianEmail' ELSE 'email' END]);

  RETURN jsonb_build_object('field', v_field);
END $$;
REVOKE ALL ON FUNCTION public.registrant_edit_consent_email(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrant_edit_consent_email(uuid, text, uuid) TO service_role;
