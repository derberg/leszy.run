-- Extras shop („Sklepik”), task 6: „Zmiana odbioru — <bieg>”, the e-mail to the buyer of a paid shop
-- order whose pickup place, hours or race date the club changed. Sent by registration-jobs
-- (shop_pickup_notices). Spec: docs/superpowers/specs/2026-12-30-extras-shop-design.md.

-- ---------------------------------------------------------------- claim_shop_pickup_notices

-- Claims the orders to tell, with the pickup the buyer was last told of (`before`) and the current one
-- (`after`). What the buyer knows is orders.pickup_told, else what they ticked last. The same statement
-- stamps pickup_told and the time, so overlapping runs never claim an order twice, several quick edits
-- become one e-mail with the last values, and a failed send is not repeated.
--
--   * Published and closed races, up to the end of race day (Warsaw) by the current event date.
--   * Something left to collect: a line not refunded in full. A buyer address (delete-my-account).
--   * `<>` is never true for a NULL: a race with no pickup now (place or hours removed) tells nobody
--     until it has a new one.
--   * The confirmation shows the current pickup and stamps pickup_told itself (orderFlow.js), so an
--     order waits here until 5 minutes after its confirmation was claimed. By then the stamp is there,
--     and a change made before the confirmation is not told twice.
CREATE FUNCTION public.claim_shop_pickup_notices(p_limit integer)
  RETURNS TABLE(order_id uuid, before jsonb, after jsonb)
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = ''
AS $$
  WITH races AS MATERIALIZED (
    SELECT rs.event_id, public.registration_shop_pickup(rs.event_id) AS pickup
      FROM public.registration_settings rs
     WHERE rs.state IN ('published', 'closed')
       AND rs.event_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date
       AND EXISTS (SELECT 1 FROM public.orders o
                    WHERE o.event_id = rs.event_id AND o.kind = 'shop' AND o.status = 'paid')
  ), due AS (
    SELECT o.id, coalesce(o.pickup_told, a.detail) AS known, r.pickup
      FROM public.orders o
      JOIN races r ON r.event_id = o.event_id
      -- The buyer's newest tick: one row per order, however often they ticked.
      CROSS JOIN LATERAL (SELECT t.detail FROM public.order_acceptances t
                           WHERE t.order_id = o.id AND t.kind = 'pickup_only'
                           ORDER BY t.accepted_at DESC, t.id DESC LIMIT 1) a
     WHERE o.kind = 'shop' AND o.status = 'paid' AND o.buyer_email IS NOT NULL
       AND o.confirmation_sent_at <= now() - interval '5 minutes'
       AND coalesce(o.pickup_told, a.detail) <> r.pickup
       AND EXISTS (SELECT 1 FROM public.order_lines l
                    WHERE l.order_id = o.id
                      AND l.amount > (SELECT coalesce(sum(f.amount), 0) FROM public.refunds f
                                       WHERE f.order_line_id = l.id AND f.dpay_status = 'accepted'))
     ORDER BY o.paid_at
     LIMIT greatest(p_limit, 0)
       FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.orders o SET pickup_told = due.pickup, pickup_notice_sent_at = now()
    FROM due WHERE o.id = due.id
  RETURNING o.id, due.known, due.pickup
$$;
REVOKE EXECUTE ON FUNCTION public.claim_shop_pickup_notices(integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_shop_pickup_notices(integer) TO service_role;
