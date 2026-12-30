-- Extras shop („Sklepik”), task 3: a shop order, its payment and its expiry.
-- Spec: docs/superpowers/specs/2026-12-30-extras-shop-design.md („Buying”, „Data and code”).
--
--   * create_shop_order: a pending order of extras alone (orders.kind 'shop'), its lines and the two
--     ticks. Unlike a voucher order it claims its stock at once, as a runner's extras do.
--   * registration_confirm_shop: confirm_order's shop branch.
--   * registration_check_shop_pickup: may a payment start with the pickup the buyer ticked?
--   * claim_shop_confirmations: a lost confirmation e-mail for the registration-jobs resend.
--
-- Recreated from its latest body on main, changed only where marked `Changed here (extras shop)`:
--   confirm_order                from 20261221120000_gift_voucher_confirm.sql
--   add_payment_attempt          from 20261030160000_registration_capacity_paid_only.sql
--   organizer_mark_paid_offline  from 20261221233000_gift_voucher_hardening.sql
--   extend_order_window          from 20261221233000_gift_voucher_hardening.sql
-- Not recreated, because they are right for a shop order as they stand: registration_order_fits (it
-- claims no place, so it always fits), registration_check_locks (a variant with sold > 0 keeps its
-- price and stays, whoever bought it), expire_orders, cancel_order and the other cancels (they give
-- back the stock of any order's extra lines). Supabase-only tables: no Drizzle migration.
--
-- Lock order (pricing-vouchers-transfers.md): the order → the attempt → the settings (FOR SHARE) → the
-- per-buyer advisory lock → the extra variants by id.

-- ---------------------------------------------------------------- create_shop_order

-- p_items = [{ variantId, qty }] (validateShopCart's rules, shop.js; any other key is ignored)
-- p_meta  = { buyerName, ip, userAgent, serviceRegulaminVersion, pickupVersion, shownPickup }
--   shownPickup is the pickup as the page showed it by the tick; it must equal registration_shop_pickup.
-- → { orderId, total, expiresAt }
-- Refusals: SHOP_ORDER_REFUSALS (shop.js); price_changed carries the total (price_changed:<grosze>), and
-- extra_unavailable and extra_sold_out the product as their DETAIL ({ name, variant } as JSON; none for a
-- variant that is not of this race).
-- The registration window is not consulted (owner decision 2026-12-30). The live money and shop flags
-- are JavaScript only: create-shop-order checks them.
CREATE FUNCTION public.create_shop_order(
  p_profile_id uuid, p_buyer_email text, p_event_id uuid, p_items jsonb,
  p_displayed_total integer, p_meta jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_profile uuid;
  v_buyer   text;
  v_x       jsonb;
  v_vid     uuid;
  v_vids    uuid[] := '{}';
  v_qtys    integer[] := '{}';
  v_rs      public.registration_settings%ROWTYPE;
  v_pickup  jsonb;
  v_found   integer;
  v_total   bigint;
  v_until   date;
  v_expires timestamptz;
  v_order   uuid;
  v_ip      inet;
  v_ua      text := left(nullif(p_meta->>'userAgent', ''), 500);
  u         record;
BEGIN
  -- P3-R4: an order belongs to a signed-in account, and its buyer address is that account's.
  SELECT p.id, lower(btrim(p.email)) INTO v_profile, v_buyer FROM public.profiles p WHERE p.id = p_profile_id;
  IF v_profile IS NULL OR v_buyer IS NULL OR v_buyer = '' THEN
    RAISE EXCEPTION 'session_required';
  END IF;
  IF p_buyer_email IS NOT NULL AND lower(btrim(p_buyer_email)) IS DISTINCT FROM v_buyer THEN
    RAISE EXCEPTION 'invalid_buyer_email';
  END IF;

  -- validateShopCart's twin. Nested, so nothing is cast before its shape is known (OR has no
  -- evaluation order).
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_cart';
  END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'invalid_cart';
  END IF;
  FOR v_x IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(v_x) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'invalid_cart';
    END IF;
    IF coalesce(v_x->>'variantId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       OR jsonb_typeof(v_x->'qty') IS DISTINCT FROM 'number'
       OR (v_x->'qty')::text !~ '^([1-9]|10)$' THEN
      RAISE EXCEPTION 'invalid_cart';
    END IF;
    v_vid := (v_x->>'variantId')::uuid;
    IF v_vid = ANY (v_vids) THEN
      RAISE EXCEPTION 'invalid_cart';
    END IF;
    v_vids := v_vids || v_vid;
    v_qtys := v_qtys || (v_x->'qty')::text::integer;
  END LOOP;

  -- Held to the end: „Opublikuj zmiany” (FOR UPDATE) cannot change a price, the switch, „Zamówienia
  -- do” or the pickup between the checks below and the order.
  SELECT * INTO v_rs FROM public.registration_settings rs WHERE rs.event_id = p_event_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  v_pickup := public.registration_shop_pickup(p_event_id);
  IF v_rs.state <> 'published' OR v_pickup IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_rs.club_id AND c.registration_enabled) THEN
    RAISE EXCEPTION 'shop_closed';
  END IF;

  -- The switch is a permission of its own: extra_competitions limits runners only.
  SELECT count(*), sum(e.price::bigint * i.qty), min(e.order_until) INTO v_found, v_total, v_until
    FROM unnest(v_vids, v_qtys) AS i(id, qty)
    JOIN public.extra_variants v ON v.id = i.id
    JOIN public.extras e ON e.id = v.extra_id
   WHERE e.event_id = p_event_id AND e.shop_enabled
     AND e.order_until >= (now() AT TIME ZONE 'Europe/Warsaw')::date;
  IF v_found <> cardinality(v_vids) THEN
    RAISE EXCEPTION 'extra_unavailable' USING DETAIL = coalesce((
      SELECT jsonb_build_object('name', e.name, 'variant', v.label)::text
        FROM public.extra_variants v
        JOIN public.extras e ON e.id = v.extra_id
       WHERE v.id = ANY (v_vids) AND e.event_id = p_event_id
         AND (e.shop_enabled AND e.order_until >= (now() AT TIME ZONE 'Europe/Warsaw')::date) IS NOT TRUE
       ORDER BY e.sort_order, e.name, v.sort_order, v.id
       LIMIT 1), '');
  END IF;
  IF v_total > 99999999 THEN -- dpay's largest amount, as in create_order
    RAISE EXCEPTION 'invalid_cart';
  END IF;

  -- At most two shop orders awaiting payment per account and event: each one holds stock.
  PERFORM pg_advisory_xact_lock(hashtext('create_shop_order:' || v_profile::text || ':' || p_event_id::text));
  IF (SELECT count(*) FROM public.orders o
       WHERE o.event_id = p_event_id AND o.kind = 'shop' AND o.status = 'pending'
         AND o.expires_at > now() AND o.buyer_profile_id = v_profile) >= 2 THEN
    RAISE EXCEPTION 'too_many_pending';
  END IF;

  IF p_displayed_total IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'price_changed:%', v_total;
  END IF;
  -- The buyer ticked „odbiorę tylko na miejscu” for the place, hours and date the page showed.
  IF p_meta->'shownPickup' IS DISTINCT FROM v_pickup THEN
    RAISE EXCEPTION 'pickup_changed';
  END IF;

  -- The stock, in variant-id order (every path's order).
  FOR u IN SELECT i.id, i.qty FROM unnest(v_vids, v_qtys) AS i(id, qty) ORDER BY i.id LOOP
    IF NOT public.claim_extra_stock(u.id, u.qty) THEN
      RAISE EXCEPTION 'extra_sold_out' USING DETAIL = (
        SELECT jsonb_build_object('name', e.name, 'variant', v.label)::text
          FROM public.extra_variants v
          JOIN public.extras e ON e.id = v.extra_id
         WHERE v.id = u.id);
    END IF;
  END LOOP;

  -- Unpaid, it lapses after 24 h, and never later than the end of the earliest „Zamówienia do” day.
  v_expires := least(now() + interval '24 hours', (v_until + 1)::timestamp AT TIME ZONE 'Europe/Warsaw');
  BEGIN
    v_ip := nullif(p_meta->>'ip', '')::inet;
  EXCEPTION WHEN others THEN
    v_ip := NULL;
  END;

  INSERT INTO public.orders (
    event_id, kind, buyer_profile_id, buyer_email, buyer_name, status, entry_total, extras_total, donation,
    total, expires_at)
  VALUES (
    p_event_id, 'shop', v_profile, v_buyer, nullif(btrim(p_meta->>'buyerName'), ''), 'pending', 0, v_total, 0,
    v_total, v_expires)
  RETURNING id INTO v_order;

  INSERT INTO public.order_lines (order_id, kind, registration_id, extra_variant_id, qty, amount)
  SELECT v_order, 'extra', NULL, i.id, i.qty, e.price * i.qty
    FROM unnest(v_vids, v_qtys) AS i(id, qty)
    JOIN public.extra_variants v ON v.id = i.id
    JOIN public.extras e ON e.id = v.extra_id
   ORDER BY i.id;

  INSERT INTO public.order_acceptances (order_id, kind, text_version, detail, ip, user_agent)
  VALUES (v_order, 'service_regulamin', p_meta->>'serviceRegulaminVersion', NULL, v_ip, v_ua),
         (v_order, 'pickup_only', p_meta->>'pickupVersion', v_pickup, v_ip, v_ua);

  RETURN jsonb_build_object('orderId', v_order, 'total', v_total, 'expiresAt', v_expires);
END $$;
REVOKE EXECUTE ON FUNCTION public.create_shop_order(uuid, text, uuid, jsonb, integer, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_order(uuid, text, uuid, jsonb, integer, jsonb) TO service_role;

-- ---------------------------------------------------------------- registration_confirm_shop

-- Internal, confirm_order's shop branch. The caller holds the order and has flipped the attempt to
-- paid; the order is pending or expired (a paid or cancelled one never gets here).
--
--   * Until expires_at + 5 minutes (confirm_order's D3-7 grace) the club's later changes do not matter:
--     the switch, „Zamówienia do”, the pickup, the event's state. A pending order still holds its stock;
--     one the expiry job got to first claims it again.
--   * Later, every product must still be sold in the shop, too.
--   * An expired order whose buyer was erased (delete-my-account, the 30-day purge) is never honoured,
--     in the grace either: nobody is left to collect the goods.
--   * Otherwise the whole payment goes back once (late_refund: unavailable, closed or stock).
CREATE FUNCTION public.registration_confirm_shop(p_order_id uuid, p_attempt_id uuid, p_txn text,
                                                 p_grosze integer, p_source text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  o        public.orders%ROWTYPE;
  v_reason text;
  v_refund jsonb;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;

  IF o.status = 'expired' AND o.buyer_email IS NULL THEN
    v_reason := 'unavailable';
  ELSIF now() > o.expires_at + interval '5 minutes' THEN
    PERFORM 1 FROM public.registration_settings rs WHERE rs.event_id = o.event_id FOR SHARE;
    v_reason := CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.registration_settings rs
                         JOIN public.clubs c ON c.id = rs.club_id AND c.registration_enabled
                        WHERE rs.event_id = o.event_id AND rs.state = 'published')
        OR EXISTS (SELECT 1 FROM public.order_lines l
                     JOIN public.extra_variants v ON v.id = l.extra_variant_id
                     JOIN public.extras e ON e.id = v.extra_id
                    WHERE l.order_id = o.id AND NOT e.shop_enabled) THEN 'unavailable'
      WHEN EXISTS (SELECT 1 FROM public.order_lines l
                     JOIN public.extra_variants v ON v.id = l.extra_variant_id
                     JOIN public.extras e ON e.id = v.extra_id
                    WHERE l.order_id = o.id
                      AND e.order_until < (now() AT TIME ZONE 'Europe/Warsaw')::date) THEN 'closed'
    END;
  END IF;

  IF v_reason IS NULL AND o.status = 'expired' THEN
    -- All of the cart or none: a refusal rolls back the variants already claimed.
    BEGIN
      PERFORM public.registration_reclaim_cart(o.id);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'stock' THEN
        RAISE;
      END IF;
      v_reason := 'stock';
    END;
  END IF;

  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, p_attempt_id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.orders SET status = 'paid', paid_at = now(), paid_transaction_id = p_txn
   WHERE id = o.id AND status IN ('pending', 'expired');
  RETURN jsonb_build_object('outcome', 'shop_paid', 'orderId', o.id);
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_confirm_shop(uuid, uuid, text, integer, text)
  FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- claim_shop_confirmations

-- A lost confirmation of a paid shop order: claim_voucher_confirmations' rule, 10 minutes after payment.
-- An order whose buyer address was erased (delete-my-account) is never claimed.
CREATE FUNCTION public.claim_shop_confirmations(p_limit integer DEFAULT 50) RETURNS SETOF uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT o.id FROM public.orders o
     WHERE o.status = 'paid' AND o.kind = 'shop' AND o.confirmation_sent_at IS NULL
       AND o.buyer_email IS NOT NULL
       AND o.paid_at <= now() - interval '10 minutes'
     ORDER BY o.paid_at
     LIMIT greatest(p_limit, 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.orders o SET confirmation_sent_at = now()
    FROM due WHERE o.id = due.id AND o.confirmation_sent_at IS NULL
  RETURNING o.id;
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_shop_confirmations(integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_shop_confirmations(integer) TO service_role;

-- ---------------------------------------------------------------- confirm_order (from 20261221120000)

CREATE OR REPLACE FUNCTION public.confirm_order(p_order_id uuid, p_txn text, p_grosze integer, p_source text) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o         public.orders%ROWTYPE;
  a         public.payment_attempts%ROWTYPE;
  v_found   boolean;
  v_closes  timestamptz;
  v_reason  text;
  v_refund  jsonb;
BEGIN
  -- (1) The order lock serialises confirm, expire and cancel of one order.
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  v_found := FOUND;

  -- (2) A correctly signed payment we cannot match is money received: alert.
  IF v_found THEN
    SELECT * INTO a FROM public.payment_attempts WHERE order_id = o.id AND dpay_transaction_id = p_txn;
    v_found := FOUND;
  END IF;
  IF NOT v_found THEN
    INSERT INTO public.operator_alerts (kind, order_id, payload, dedupe_key)
    VALUES ('unknown_attempt', o.id, jsonb_build_object(
      'orderId', p_order_id, 'txn', p_txn, 'grosze', p_grosze, 'source', p_source),
      'unknown_attempt:' || coalesce(p_txn, ''))
    ON CONFLICT ON CONSTRAINT operator_alerts_dedupe_key_key DO NOTHING;
    RETURN jsonb_build_object('outcome', 'unknown_attempt');
  END IF;

  -- (3) Ruling 6: a mismatch never confirms and never refunds.
  IF p_grosze IS DISTINCT FROM a.grosze OR p_grosze IS DISTINCT FROM o.total THEN
    INSERT INTO public.operator_alerts (kind, order_id, payload, dedupe_key)
    VALUES ('amount_mismatch', o.id, jsonb_build_object(
      'attemptId', a.id, 'txn', p_txn, 'grosze', p_grosze, 'expected', o.total, 'source', p_source),
      'amount_mismatch:' || p_txn)
    ON CONFLICT ON CONSTRAINT operator_alerts_dedupe_key_key DO NOTHING;
    RETURN jsonb_build_object('outcome', 'amount_mismatch');
  END IF;

  -- (4) Ruling 8: only this statement leads to a confirmation or a refund.
  UPDATE public.payment_attempts SET status = 'paid', paid_at = now()
   WHERE id = a.id AND status = 'created';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('outcome',
      CASE WHEN o.status = 'paid' AND o.paid_transaction_id = p_txn THEN 'already_confirmed' ELSE 'already_handled' END);
  END IF;

  -- (5) Branch on the order. An order paid outside the system (paid_offline_at) is paid: a payment
  -- of one of its old attempts is a double payment, refunded in full.
  IF o.status = 'paid' THEN
    v_refund := public.registration_refund_attempt(o.id, a.id, p_grosze, 'double_payment', 'double_payment', p_source);
    RETURN jsonb_build_object('outcome', 'double_payment', 'refund', v_refund);
  END IF;
  IF o.status = 'cancelled' THEN
    v_refund := public.registration_refund_attempt(o.id, a.id, p_grosze, 'late_refund', 'cancelled', p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;
  -- Changed here (competition change): a surcharge owns no registration. Its payment moves the
  -- entry it was made for, or is refunded in full; nothing below applies to it.
  IF o.kind = 'surcharge' THEN
    RETURN public.registration_confirm_surcharge(o.id, a.id, p_txn, p_grosze, p_source);
  END IF;
  -- Changed here (gift voucher): a voucher order owns no registration either. Its payment issues the
  -- voucher and holds its place, or is refunded in full.
  IF o.kind = 'voucher' THEN
    RETURN public.registration_confirm_voucher(o.id, a.id, p_txn, p_grosze, p_source);
  END IF;
  -- Changed here (extras shop): a shop order owns no registration and no place, only stock.
  IF o.kind = 'shop' THEN
    RETURN public.registration_confirm_shop(o.id, a.id, p_txn, p_grosze, p_source);
  END IF;

  -- D3-1: the order's competitions (category_id order), then the settings, before
  -- any registration is written. Both a pending and an expired order claim their
  -- slots here (P3-R15: the limit counts paid entries only), so both lock the
  -- competitions FOR UPDATE.
  PERFORM 1 FROM public.competitions c
   WHERE c.category_id IN (SELECT r.category_id FROM public.registrations r WHERE r.order_id = o.id)
   ORDER BY c.category_id
     FOR UPDATE;
  -- Ruling P3-R5: nothing is claimed in a competition hidden meanwhile, nor in an
  -- event no longer published, nor where the entry no longer fits what the competition
  -- became; the payment is refunded. A pending order whose window is still open blocks
  -- hiding (registration_competition_in_use), so for it this only fires past expires_at,
  -- before the expiry job ran.
  IF public.registration_order_unavailable(o.id, o.event_id) THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, 'unavailable');
    v_refund := public.registration_refund_attempt(o.id, a.id, p_grosze, 'late_refund', 'unavailable', p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  -- D3-7: at or after closes_at only an attempt created before it and confirmed
  -- within a 5-minute grace (the literal below) is accepted; everything else is
  -- refunded in full.
  SELECT rs.closes_at INTO v_closes FROM public.registration_settings rs WHERE rs.event_id = o.event_id
     FOR KEY SHARE;
  IF v_closes IS NULL
     OR (now() >= v_closes AND NOT (a.created_at < v_closes AND now() < v_closes + interval '5 minutes')) THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, 'closed');
    v_refund := public.registration_refund_attempt(o.id, a.id, p_grosze, 'late_refund', 'closed', p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  -- The claim (P3-R15): every slot of the order, or none; a refusal ('duplicate',
  -- 'full', 'voucher', 'stock') refunds the whole order (never split, whatever it spans).
  v_reason := public.registration_claim_order(o.id, o.status);
  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, a.id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.orders SET status = 'paid', paid_at = now(), paid_transaction_id = p_txn
   WHERE id = o.id AND status IN ('pending', 'expired');
  PERFORM public.insert_registration_participant(r.id)
     FROM public.registrations r WHERE r.order_id = o.id AND r.status = 'confirmed' ORDER BY r.id;
  RETURN jsonb_build_object('outcome', CASE WHEN o.status = 'pending' THEN 'confirmed' ELSE 'late_confirmed' END);
END $$;
REVOKE EXECUTE ON FUNCTION public.confirm_order(uuid, text, integer, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_order(uuid, text, integer, text) TO service_role;

-- ---------------------------------------------------------------- registration_check_shop_pickup

-- May a payment of this shop order start? The pickup the buyer ticked must be the current one.
-- p_tick = { shownPickup, textVersion, ip, userAgent }: the tick given with this payment, shownPickup as the page
-- showed it; null: none, and the buyer's newest stored tick must be the current pickup.
-- → the pickup to store as a further tick, or null when the newest stored one is it already.
-- Raises pickup_missing (the club has no pickup now) and pickup_changed (the current one as its DETAIL).
-- add_payment_attempt decides with it, under the order's lock. pay-order also asks it first, so that a page with
-- an old pickup starts nothing at dpay. The settings are held FOR SHARE: „Opublikuj zmiany” (FOR UPDATE)
-- cannot change the pickup before the attempt is there.
CREATE FUNCTION public.registration_check_shop_pickup(p_order_id uuid, p_tick jsonb) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_event  uuid;
  v_pickup jsonb;
  v_ticked jsonb;
BEGIN
  SELECT rs.event_id INTO v_event FROM public.registration_settings rs
   WHERE rs.event_id = (SELECT o.event_id FROM public.orders o WHERE o.id = p_order_id)
     FOR SHARE;
  v_pickup := public.registration_shop_pickup(v_event);
  IF v_pickup IS NULL THEN
    RAISE EXCEPTION 'pickup_missing';
  END IF;
  SELECT a.detail INTO v_ticked FROM public.order_acceptances a
   WHERE a.order_id = p_order_id AND a.kind = 'pickup_only'
   ORDER BY a.accepted_at DESC, a.id DESC
   LIMIT 1;
  IF (CASE WHEN p_tick IS NULL THEN v_ticked ELSE p_tick->'shownPickup' END) IS DISTINCT FROM v_pickup THEN
    RAISE EXCEPTION 'pickup_changed' USING DETAIL = v_pickup::text;
  END IF;
  RETURN CASE WHEN v_ticked IS DISTINCT FROM v_pickup THEN v_pickup END;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_check_shop_pickup(uuid, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_check_shop_pickup(uuid, jsonb) TO service_role;

-- ---------------------------------------------------------------- add_payment_attempt (from 20261030160000)

-- Changed here (extras shop): p_tick, the buyer's tick for the current pickup, given with this payment; stored
-- (registration_check_shop_pickup says when) in this transaction, so never without the attempt. Without it, and
-- for every order that is not a shop order, everything is as before.
DROP FUNCTION public.add_payment_attempt(uuid, text, integer);
CREATE FUNCTION public.add_payment_attempt(p_order_id uuid, p_txn text, p_grosze integer, p_tick jsonb DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o        public.orders%ROWTYPE;
  v_id     uuid;
  v_pickup jsonb;
  v_ip     inet;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.status <> 'pending' OR o.expires_at <= now() THEN
    RAISE EXCEPTION 'not_payable';
  END IF;
  -- User decision: no new payment once registration has closed.
  -- Changed here (extras shop): the shop does not follow the registration window (owner decision
  -- 2026-12-30). A shop order is payable until its own expires_at.
  IF o.kind <> 'shop' AND NOT EXISTS (SELECT 1 FROM public.registration_settings rs
                  WHERE rs.event_id = o.event_id AND rs.closes_at > now()) THEN
    RAISE EXCEPTION 'not_payable';
  END IF;
  -- Changed here (extras shop): no payment for a pickup the buyer did not tick.
  IF o.kind = 'shop' THEN
    v_pickup := public.registration_check_shop_pickup(o.id, p_tick);
  END IF;
  IF p_grosze IS DISTINCT FROM o.total THEN
    RAISE EXCEPTION 'amount_mismatch';
  END IF;
  -- P3-R15, for the payer only: no payment starts into a competition the paid entries
  -- already fill. Not the authority (no lock is taken): confirm_order's claim is, and a
  -- payment that loses the race there is refunded in full.
  IF NOT public.registration_order_fits(o.id) THEN
    RAISE EXCEPTION 'full';
  END IF;
  INSERT INTO public.payment_attempts (order_id, dpay_transaction_id, grosze)
  VALUES (o.id, p_txn, p_grosze)
  RETURNING id INTO v_id;
  -- Changed here (extras shop): the new tick beside the old one. clock_timestamp(): the order's lock is held,
  -- so the ticks are dated in the order they were stored, which now() (the start) does not promise.
  IF v_pickup IS NOT NULL THEN
    BEGIN
      v_ip := nullif(p_tick->>'ip', '')::inet;
    EXCEPTION WHEN others THEN
      v_ip := NULL;
    END;
    INSERT INTO public.order_acceptances (order_id, kind, text_version, detail, accepted_at, ip, user_agent)
    VALUES (o.id, 'pickup_only', p_tick->>'textVersion', v_pickup, clock_timestamp(), v_ip, left(nullif(p_tick->>'userAgent', ''), 500));
  END IF;
  RETURN v_id;
END $$;
REVOKE EXECUTE ON FUNCTION public.add_payment_attempt(uuid, text, integer, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_payment_attempt(uuid, text, integer, jsonb) TO service_role;

-- ---------------------------------------------------------------- organizer_mark_paid_offline (from 20261221233000)

CREATE OR REPLACE FUNCTION public.organizer_mark_paid_offline(p_order_id uuid, p_actor uuid, p_note text) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o        public.orders%ROWTYPE;
  v_note   text := btrim(coalesce(p_note, ''));
  v_date   date;
  v_reason text;
  v_ids    uuid[];
BEGIN
  IF char_length(v_note) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'invalid_note';
  END IF;
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Changed here: a surcharge confirmed here would be paid without moving its entry.
  IF o.kind = 'surcharge' THEN
    RAISE EXCEPTION 'surcharge';
  END IF;
  -- Changed here (hardening): a gift voucher order confirmed here would be paid with no voucher issued.
  IF o.kind = 'voucher' THEN
    RAISE EXCEPTION 'voucher_order';
  END IF;
  -- Changed here (extras shop): a shop order is paid online only.
  IF o.kind = 'shop' THEN
    RAISE EXCEPTION 'shop_order';
  END IF;
  IF o.status = 'paid' THEN
    RAISE EXCEPTION 'paid';
  END IF;
  IF o.status = 'cancelled' THEN
    RAISE EXCEPTION 'cancelled';
  END IF;
  IF o.total = 0 THEN
    RAISE EXCEPTION 'free';
  END IF;
  -- An expired order whose buyer address is gone was erased: purge_expired_registrations (30 days
  -- after expiry) or delete-my-account anonymised its entries. Confirming it would claim a slot for
  -- „Usunięte zgłoszenie” and revive an erased entry on the start list.
  IF o.buyer_email IS NULL THEN
    RAISE EXCEPTION 'erased';
  END IF;
  IF EXISTS (SELECT 1 FROM public.payment_attempts pa WHERE pa.order_id = o.id AND pa.status <> 'created') THEN
    RAISE EXCEPTION 'payment_received';
  END IF;
  SELECT rs.event_date INTO v_date FROM public.registration_settings rs WHERE rs.event_id = o.event_id;
  IF v_date IS NULL OR now() >= public.registration_refund_cutoff(v_date) THEN
    RAISE EXCEPTION 'race_day';
  END IF;

  PERFORM 1 FROM public.competitions c
   WHERE c.category_id IN (SELECT r.category_id FROM public.registrations r WHERE r.order_id = o.id)
   ORDER BY c.category_id
     FOR UPDATE;
  IF public.registration_order_unavailable(o.id, o.event_id) THEN
    RAISE EXCEPTION 'unavailable';
  END IF;
  PERFORM 1 FROM public.registration_settings rs WHERE rs.event_id = o.event_id FOR KEY SHARE;

  v_reason := public.registration_claim_order(o.id, o.status);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION '%', v_reason;
  END IF;

  UPDATE public.orders
     SET status = 'paid', paid_at = now(), paid_offline_at = now(), offline_note = v_note, offline_marked_by = p_actor
   WHERE id = o.id;
  PERFORM public.insert_registration_participant(r.id)
     FROM public.registrations r WHERE r.order_id = o.id AND r.status = 'confirmed' ORDER BY r.id;
  SELECT coalesce(array_agg(r.id ORDER BY r.id), '{}') INTO v_ids
    FROM public.registrations r WHERE r.order_id = o.id AND r.status = 'confirmed';
  RETURN jsonb_build_object('outcome', CASE WHEN o.status = 'pending' THEN 'confirmed' ELSE 'late_confirmed' END,
                            'registrations', to_jsonb(v_ids));
END $$;
REVOKE EXECUTE ON FUNCTION public.organizer_mark_paid_offline(uuid, uuid, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.organizer_mark_paid_offline(uuid, uuid, text) TO service_role;

-- ---------------------------------------------------------------- extend_order_window (from 20261221233000)

CREATE OR REPLACE FUNCTION public.extend_order_window(p_order_id uuid, p_until timestamptz, p_actor uuid) RETURNS timestamptz
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o        public.orders%ROWTYPE;
  v_closes timestamptz;
  v_until  timestamptz;
  v_date   date;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Changed here (hardening): a gift voucher order keeps the window create_voucher_order set.
  IF o.kind = 'voucher' THEN
    RAISE EXCEPTION 'voucher_order';
  END IF;
  -- Changed here (extras shop): a shop order keeps the window create_shop_order set (at most 24 h, and
  -- never past „Zamówienia do”).
  IF o.kind = 'shop' THEN
    RAISE EXCEPTION 'shop_order';
  END IF;
  SELECT rs.closes_at, rs.event_date INTO v_closes, v_date
    FROM public.registration_settings rs WHERE rs.event_id = o.event_id FOR SHARE;
  -- Review fix 4: least() skips a NULL, so a missing closes_at must not leave the 14 days alone.
  -- The end of race day (Warsaw) is as late as closes_at may ever be (registration_check_locks).
  v_closes := least(v_closes, ((v_date + 1)::timestamp AT TIME ZONE 'Europe/Warsaw'));

  UPDATE public.orders
     SET expires_at = p_until, extended_at = now(), extended_by = p_actor, reminder_sent_at = NULL
   WHERE id = p_order_id AND status = 'pending' AND expires_at > now()
     AND p_until > expires_at
     AND v_closes IS NOT NULL
     AND p_until <= least(now() + interval '14 days', v_closes)
  RETURNING expires_at INTO v_until;
  IF FOUND THEN
    RETURN v_until;
  END IF;
  IF o.status <> 'pending' OR o.expires_at <= now() THEN
    RAISE EXCEPTION 'expired';
  END IF;
  RAISE EXCEPTION 'invalid_until';
END $$;
REVOKE EXECUTE ON FUNCTION public.extend_order_window(uuid, timestamptz, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.extend_order_window(uuid, timestamptz, uuid) TO service_role;
