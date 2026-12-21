-- Gift voucher, task 9 (fix round 1): retention of order_acceptances on an order that expired unpaid
-- or was cancelled.
--
-- purge_expired_registrations() recreated from its newest body on main
-- (20261101150000_team_name_purge.sql), changed only where marked `Changed here (gift voucher)`:
-- the order_acceptances of the orders it purges (expired or cancelled 30+ days ago, voucher orders
-- included) lose ip and user_agent; the rows stay. Their count is added to the return value, like
-- consent_acceptances'. A paid order's acceptances are the evidence of the no-refund term and are
-- kept with the order, as a live entry's consent_acceptances are: only delete-my-account nulls their
-- ip and user agent.
-- CREATE OR REPLACE keeps the function's grants; the REVOKE/GRANT lines are repeated as in the source.
-- Supabase-only tables: no Drizzle migration.

CREATE OR REPLACE FUNCTION public.purge_expired_registrations() RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_regs   integer;
  v_acc    integer;
  v_orders integer;
  v_oacc   integer;
  v_teams  integer;
  v_gone   constant text := 'Usunięte zgłoszenie';
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS pg_temp.purge_orders (id uuid PRIMARY KEY) ON COMMIT DROP;
  TRUNCATE pg_temp.purge_orders;
  INSERT INTO pg_temp.purge_orders (id)
  SELECT o.id FROM public.orders o
   WHERE (o.status = 'expired' AND o.expires_at <= now() - interval '30 days')
      OR (o.status = 'cancelled' AND o.cancelled_at <= now() - interval '30 days');

  UPDATE public.registrations r
     SET first_name = v_gone, last_name = v_gone, profile_id = NULL,
         email = NULL, phone = NULL, birth_date = NULL, city = NULL, club = NULL,
         ice_name = NULL, ice_phone = NULL, nationality = NULL,
         guardian_profile_id = NULL, guardian_name = NULL, guardian_email = NULL
    FROM pg_temp.purge_orders p
   WHERE r.order_id = p.id
     AND r.status IN ('expired', 'cancelled')
     AND (r.first_name, r.last_name, r.profile_id, r.email, r.phone, r.birth_date, r.city, r.club,
          r.ice_name, r.ice_phone, r.nationality, r.guardian_profile_id, r.guardian_name, r.guardian_email)
         IS DISTINCT FROM
         (v_gone, v_gone, NULL::uuid, NULL::text, NULL::text, NULL::date, NULL::text, NULL::text,
          NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::text, NULL::text);
  GET DIAGNOSTICS v_regs = ROW_COUNT;

  UPDATE public.consent_acceptances ca
     SET ip = NULL, user_agent = NULL
    FROM public.registrations r
    JOIN pg_temp.purge_orders p ON p.id = r.order_id
   WHERE ca.registration_id = r.id
     AND r.status IN ('expired', 'cancelled')
     AND (ca.ip IS NOT NULL OR ca.user_agent IS NOT NULL);
  GET DIAGNOSTICS v_acc = ROW_COUNT;

  UPDATE public.orders o
     SET buyer_email = NULL, buyer_name = NULL
    FROM pg_temp.purge_orders p
   WHERE o.id = p.id
     AND (o.buyer_email IS NOT NULL OR o.buyer_name IS NOT NULL)
     AND o.paid_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.payment_attempts a
                      WHERE a.order_id = o.id AND a.status IN ('paid', 'refunded'))
     AND NOT EXISTS (SELECT 1 FROM public.refunds f WHERE f.order_id = o.id);
  GET DIAGNOSTICS v_orders = ROW_COUNT;

  -- Changed here (gift voucher): the order-level ticks (order_acceptances: a voucher order's service
  -- regulamin and forfeit sentence) of an order that expired unpaid or was cancelled lose the buyer's
  -- ip and user agent, like the consent_acceptances of its entries above, whether or not money moved.
  -- A voucher order has no registration, so the step above never reaches its ticks. Right after the
  -- order itself: the parent row before its children.
  UPDATE public.order_acceptances oa
     SET ip = NULL, user_agent = NULL
    FROM pg_temp.purge_orders p
   WHERE oa.order_id = p.id
     AND (oa.ip IS NOT NULL OR oa.user_agent IS NOT NULL);
  GET DIAGNOSTICS v_oacc = ROW_COUNT;

  -- The team of an anonymised captain: its name goes with its people (final review I-2).
  SELECT coalesce(sum(public.neutralise_team_name(t.id)), 0)::integer INTO v_teams
    FROM public.teams t
    JOIN public.registrations r ON r.id = t.captain_registration_id
    JOIN pg_temp.purge_orders p ON p.id = r.order_id
   WHERE r.status IN ('expired', 'cancelled');

  RETURN v_regs + v_acc + v_orders + v_oacc + v_teams;
END $$;
REVOKE EXECUTE ON FUNCTION public.purge_expired_registrations() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_registrations() TO service_role;
