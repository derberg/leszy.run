-- Gift voucher, task 9: retention of the buyer's gift texts.
--
-- purge_registration_contact_data() recreated from its newest body on main
-- (20261201100000_email_delivery_events.sql), changed only where marked `Changed here (gift voucher)`:
-- for events whose Warsaw event date is 30+ days past, a voucher order's gift_dedication and
-- gift_from are nulled. gift_occasion, buyer_email/buyer_name (kept with the payment records, erased
-- only by delete-my-account) and the voucher row stay. order_acceptances keep their ip/user_agent
-- like the order (evidence of the no-refund term); delete-my-account nulls them.
-- CREATE OR REPLACE keeps the function's grants; the REVOKE/GRANT lines are repeated as in the source.
-- Supabase-only tables: no Drizzle migration.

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
  -- Changed here (gift voucher): the dedication and „Od kogo” the buyer typed on a gift voucher
  -- order are contact-like free text and go with the rest. The order, its amounts, occasion, buyer
  -- address (the accounting record) and the voucher stay. Not counted in the return value, like the
  -- delivery rows. First, because orders come first in the registration lock order
  -- (pricing-vouchers-transfers.md).
  UPDATE public.orders o
     SET gift_dedication = NULL, gift_from = NULL
    FROM public.registration_settings rs
   WHERE o.kind = 'voucher'
     AND o.event_id = rs.event_id
     AND rs.event_date IS NOT NULL
     AND rs.event_date <= v_cutoff
     AND (o.gift_dedication IS NOT NULL OR o.gift_from IS NOT NULL);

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
