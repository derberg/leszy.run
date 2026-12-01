-- E-mail delivery issues in Zgłoszenia (spec docs/superpowers/specs/2026-11-30-email-delivery-issues-design.md §3, §7).
--
-- email_delivery_events holds what SendGrid's event webhook reported about a registration mail:
-- one row per SendGrid event and registration named in the mail's tags. No plaintext address: only
-- the SHA-256 of the lower-cased recipient (UTF-8, hex), which registration_email_issues() compares
-- with the role's current address, so correcting the address closes the old issue at once.
-- Service role only; deleted with the registration (FK cascade) and 30 days after the race
-- (purge_registration_contact_data, recreated below).

CREATE TABLE public.email_delivery_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id uuid NOT NULL REFERENCES public.registrations(id) ON DELETE CASCADE,
  event_id        uuid NOT NULL,
  order_id        uuid,
  kind            text NOT NULL CHECK (kind IN (
                    'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
                    'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
                    'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
                    'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
                    'team_swap', 'organizer_message', 'change_notice')),
  ref_id          text,
  to_role         text NOT NULL CHECK (to_role IN ('runner', 'guardian', 'buyer', 'captain', 'holder', 'sender')),
  outcome         text NOT NULL CHECK (outcome IN ('delivered', 'bounced', 'blocked', 'dropped')),
  reason          text CHECK (char_length(reason) <= 300),
  address_sha256  text NOT NULL CHECK (address_sha256 ~ '^[0-9a-f]{64}$'),
  sg_event_id     text NOT NULL,
  sg_message_id   text,
  occurred_at     timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_delivery_events_sg_event_registration_key UNIQUE (sg_event_id, registration_id)
);
CREATE INDEX email_delivery_events_latest_idx
  ON public.email_delivery_events (registration_id, kind, to_role, occurred_at DESC);
CREATE INDEX email_delivery_events_event_idx ON public.email_delivery_events (event_id);
-- export-my-data and delete-my-account find a person's rows by the hash of their address.
CREATE INDEX email_delivery_events_address_idx ON public.email_delivery_events (address_sha256);

ALTER TABLE public.email_delivery_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.email_delivery_events FROM anon, authenticated;
GRANT ALL ON TABLE public.email_delivery_events TO service_role;

-- The open issues of one event: per (registration, kind, role) the newest row about the role's
-- current address (runner, captain, holder, sender: the registration's e-mail; guardian: its
-- guardian_email; buyer: the buyer_email of the row's own order_id when it has one, because a
-- surcharge order can bill somebody other than the entry's original order (the holder after a
-- package transfer), else of the registration's order; with no order at all (a free registration)
-- the address of the account that registered the entry, registered_by_profile_id, which is who
-- register-free mails), kept when it is not `delivered`. Rows about another address are left out
-- before the newest is picked, so a corrected address closes the old issue at once and a late event
-- for the old address neither reopens it nor hides a failure on the new one. The event is taken
-- from the registration and the row alike. order_id (that order) and ref_id (the consent request,
-- transfer or refund the mail was about) let the organizer's re-send find the same mail.
CREATE OR REPLACE FUNCTION public.registration_email_issues(p_event uuid)
  RETURNS TABLE (registration_id uuid, kind text, to_role text, outcome text, reason text, occurred_at timestamptz,
                 order_id uuid, ref_id text)
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
  SELECT l.registration_id, l.kind, l.to_role, l.outcome, l.reason, l.occurred_at, l.order_id, l.ref_id
    FROM (
      SELECT DISTINCT ON (e.registration_id, e.kind, e.to_role)
             e.registration_id, e.kind, e.to_role, e.outcome, e.reason, e.occurred_at,
             o.id AS order_id, e.ref_id
        FROM public.email_delivery_events e
        JOIN public.registrations r ON r.id = e.registration_id
        LEFT JOIN public.orders o ON o.id = coalesce(e.order_id, r.order_id)
        LEFT JOIN public.profiles bp ON bp.id = r.registered_by_profile_id AND bp.deleted_at IS NULL
        CROSS JOIN LATERAL (
          SELECT CASE e.to_role
                   WHEN 'guardian' THEN r.guardian_email
                   WHEN 'buyer'    THEN CASE WHEN o.id IS NOT NULL THEN o.buyer_email ELSE bp.email END
                   ELSE r.email
                 END AS current_address
        ) c
       WHERE r.event_id = p_event
         AND e.event_id = p_event
         AND c.current_address IS NOT NULL
         AND e.address_sha256 = encode(pg_catalog.sha256(convert_to(lower(c.current_address), 'UTF8')), 'hex')
       ORDER BY e.registration_id, e.kind, e.to_role, e.occurred_at DESC, e.created_at DESC, e.id DESC
    ) l
   WHERE l.outcome <> 'delivered'
$$;
REVOKE ALL ON FUNCTION public.registration_email_issues(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_email_issues(uuid) TO service_role;

-- The body is 20261103190000's, plus one DELETE: an event's delivery rows go 30 days after the race,
-- with the rest of its contact data. They are not counted in the return value, so a second run still
-- returns 0 as before.
CREATE OR REPLACE FUNCTION public.purge_registration_contact_data() RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_cutoff date := (now() AT TIME ZONE 'Europe/Warsaw')::date - 30;
  v_regs   integer;
  v_parts  integer;
  v_teams  integer;
  v_trans  integer;
BEGIN
  UPDATE public.registrations r
     SET phone = NULL, ice_name = NULL, ice_phone = NULL, guardian_name = NULL, guardian_email = NULL
    FROM public.registration_settings rs
   WHERE rs.event_id = r.event_id
     AND rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff
     AND (r.phone IS NOT NULL OR r.ice_name IS NOT NULL OR r.ice_phone IS NOT NULL
          OR r.guardian_name IS NOT NULL OR r.guardian_email IS NOT NULL);
  GET DIAGNOSTICS v_regs = ROW_COUNT;

  UPDATE public.participants p
     SET phone = NULL
    FROM public.registrations r
    JOIN public.registration_settings rs ON rs.event_id = r.event_id
   WHERE p.registration_id = r.id
     AND rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff
     AND p.phone IS NOT NULL;
  GET DIAGNOSTICS v_parts = ROW_COUNT;

  SELECT coalesce(sum(public.neutralise_team_name(t.id)), 0)::integer INTO v_teams
    FROM public.teams t
    JOIN public.registration_settings rs ON rs.event_id = t.event_id
   WHERE rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff;

  -- Plan 7 (final review I-3): the address an invite was sent to. An open invite of a past race
  -- cannot be accepted any more; it is expired first, because a pending invite must keep an address
  -- (transfers_pending_has_address). Then every transfer of the event loses to_email; the rows stay
  -- as the record of where a package went.
  UPDATE public.transfers t
     SET status = 'expired'
    FROM public.registration_settings rs
   WHERE rs.event_id = t.event_id
     AND rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff
     AND t.status = 'pending';
  UPDATE public.transfers t
     SET to_email = NULL
    FROM public.registration_settings rs
   WHERE rs.event_id = t.event_id
     AND rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff
     AND t.to_email IS NOT NULL;
  GET DIAGNOSTICS v_trans = ROW_COUNT;

  -- E-mail delivery issues: what SendGrid reported about the event's mail.
  DELETE FROM public.email_delivery_events e
   WHERE e.event_id IN (SELECT rs.event_id
                          FROM public.registration_settings rs
                         WHERE rs.event_date IS NOT NULL
                           AND rs.event_date <= v_cutoff);

  RETURN v_regs + v_parts + v_teams + v_trans;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.purge_registration_contact_data() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_registration_contact_data() TO service_role;
