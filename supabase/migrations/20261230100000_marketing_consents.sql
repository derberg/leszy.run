-- Consent to marketing e-mails, one per account: an append-only log of every answer, with the exact
-- text the person was shown. The newest row (highest id) is the current state; no row = never asked or
-- never answered. Nothing sends such e-mail yet; whatever does must take its addresses from
-- marketing_consent_recipients().
-- profiles are the accounts (there are no auth.users rows), and delete-my-account soft-deletes them, so
-- the rows stay as evidence. ON DELETE RESTRICT: a hard delete must not take the evidence with it.
-- Supabase-only table: no Drizzle migration, no synced_at trigger.
CREATE TABLE public.marketing_consents (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  decision     text NOT NULL CHECK (decision IN ('granted', 'declined', 'withdrawn')),
  text_version text NOT NULL,
  text         text NOT NULL,
  source       text NOT NULL
    CHECK (source IN ('onboarding', 'registration', 'club', 'settings', 'email_link', 'account_deleted')),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketing_consents_profile_idx ON public.marketing_consents (profile_id, id DESC);

ALTER TABLE public.marketing_consents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketing_consents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.marketing_consents TO service_role;

-- Files one answer and returns the resulting status (none, granted, declined, withdrawn). The profile
-- row lock makes simultaneous clicks take turns, so each reads the other's row:
--   granted    a row unless already granted
--   declined   a row on the first answer; `withdrawn` when granted („Nie, dziękuję” in a tab left open
--              after the consent was given elsewhere); otherwise nothing
--   withdrawn  a row only when granted
CREATE FUNCTION public.record_marketing_consent(
  p_profile_id uuid, p_decision text, p_text_version text, p_text text, p_source text
) RETURNS text
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_current text;
  v_new text;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('granted', 'declined', 'withdrawn') THEN
    RAISE EXCEPTION 'invalid_decision';
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = p_profile_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile_not_found';
  END IF;

  SELECT c.decision INTO v_current
    FROM public.marketing_consents c
   WHERE c.profile_id = p_profile_id
   ORDER BY c.id DESC
   LIMIT 1;

  v_new := CASE
    WHEN p_decision = 'granted' AND v_current IS DISTINCT FROM 'granted' THEN 'granted'
    WHEN p_decision = 'declined' AND v_current IS NULL THEN 'declined'
    WHEN p_decision IN ('declined', 'withdrawn') AND v_current = 'granted' THEN 'withdrawn'
  END;
  IF v_new IS NULL THEN
    RETURN COALESCE(v_current, 'none');
  END IF;

  INSERT INTO public.marketing_consents (profile_id, decision, text_version, text, source)
  VALUES (p_profile_id, v_new, p_text_version, p_text, p_source);
  RETURN v_new;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.record_marketing_consent(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketing_consent(uuid, text, text, text, text) TO service_role;

-- Everybody a marketing e-mail may go to: the last answer is `granted`, the account is live and has an
-- address. PostgREST returns at most 1000 rows per request, so a caller must page.
CREATE FUNCTION public.marketing_consent_recipients() RETURNS TABLE(profile_id uuid, email text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
  SELECT p.id, p.email
    FROM public.profiles p
    JOIN LATERAL (
      SELECT c.decision FROM public.marketing_consents c
       WHERE c.profile_id = p.id ORDER BY c.id DESC LIMIT 1
    ) latest ON latest.decision = 'granted'
   WHERE p.deleted_at IS NULL AND btrim(p.email) <> ''
   ORDER BY p.id
$$;
REVOKE EXECUTE ON FUNCTION public.marketing_consent_recipients() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.marketing_consent_recipients() TO service_role;
