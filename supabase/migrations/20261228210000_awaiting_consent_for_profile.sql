-- The entries that wait for THIS person's acceptance: „Moje zapisy”, the event page and the consent page
-- without the e-mailed link. registrations.profile_id stays NULL until accept_consent_request, so the
-- lists that look by profile never showed an added adult (or a team child's named parent) their entry.
-- Matched by the address the consent request goes to (consentRecipient: guardian_email for a child, else
-- email) and the profile's own address, which a login code proved; case and outer spaces ignored.
-- Only confirmed + awaiting, and only while an acceptance is possible: the request neither used nor
-- expired, and with no request at all (the crash window) until the race day is over.
CREATE FUNCTION public.awaiting_consent_for(p_profile_id uuid) RETURNS SETOF uuid
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
  SELECT r.id
    FROM public.profiles p
    JOIN public.registrations r
      ON lower(btrim(CASE WHEN r.guardian_named OR r.guardian_name IS NOT NULL OR r.guardian_profile_id IS NOT NULL
                               OR r.guardian_removed_at IS NOT NULL
                          THEN r.guardian_email ELSE r.email END)) = lower(btrim(p.email))
    JOIN public.registration_settings rs ON rs.event_id = r.event_id
   WHERE p.id = p_profile_id
     AND r.status = 'confirmed'
     AND r.consent_state = 'awaiting'
     AND rs.state <> 'draft'
     AND (rs.event_date IS NULL OR rs.event_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date)
     AND NOT EXISTS (SELECT 1 FROM public.consent_requests c
                      WHERE c.registration_id = r.id AND (c.used_at IS NOT NULL OR c.expires_at <= now()))
   ORDER BY r.created_at, r.id
$$;
REVOKE EXECUTE ON FUNCTION public.awaiting_consent_for(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.awaiting_consent_for(uuid) TO service_role;

-- Every signed-in visit of an event page asks: only the few awaiting rows are read.
CREATE INDEX registrations_awaiting_consent_idx ON public.registrations (event_id)
  WHERE status = 'confirmed' AND consent_state = 'awaiting';
