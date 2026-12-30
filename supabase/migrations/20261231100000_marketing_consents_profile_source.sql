-- marketing_consents: the card at the top of the profile is one more place where the consent is given.
-- Every value already stored stays allowed.
ALTER TABLE public.marketing_consents
  DROP CONSTRAINT marketing_consents_source_check,
  ADD CONSTRAINT marketing_consents_source_check
    CHECK (source IN ('onboarding', 'registration', 'profile', 'settings', 'email_link', 'account_deleted'));
