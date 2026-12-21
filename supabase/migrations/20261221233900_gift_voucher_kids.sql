-- Gift voucher for a kids competition (owner decision 2026-12-21, „dorób tutaj”): a voucher can be sold for
-- a paid individual competition whether or not it is a kids one. Team competitions stay excluded. A child's
-- entry from the voucher is made by the guardian through the existing group/minor flow (create_order and
-- registration_group_insert never looked at is_kids for a code: the code binds the competition only).
--
--   * create_voucher_order: no longer refuses `not_eligible` for competitions.is_kids.
--   * registration_confirm_voucher: a paid voucher order of a kids competition is issued, no longer
--     refunded as 'unavailable'. (Until now an organizer who switched a competition to kids after a sale
--     turned its unpaid orders into late refunds; the voucher no longer depends on the flag.)
--
-- Recreated from their newest bodies, changed only where marked `Changed here (kids)`:
--   create_voucher_order          from 20261221200000_gift_voucher_valid_until_at_order.sql
--   registration_confirm_voucher  from 20261221233800_gift_voucher_close_moved.sql
-- Lock order unchanged (pricing-vouchers-transfers.md); grants kept explicit.
-- Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- create_voucher_order (from 20261221200000)

CREATE OR REPLACE FUNCTION public.create_voucher_order(
  p_profile_id uuid, p_buyer_email text, p_category_id uuid,
  p_displayed_total integer, p_gift jsonb, p_meta jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_from       timestamptz;
  v_profile    uuid;
  v_buyer      text;
  v_occasion   text;
  v_dedication text;
  v_gift_from  text;
  v_comp       public.competitions%ROWTYPE;
  v_rs         public.registration_settings%ROWTYPE;
  v_tier       uuid;
  v_tier_ends  date;
  v_label      text;
  v_price      integer;
  v_order      uuid;
  v_expires    timestamptz;
  v_valid      timestamptz;
  v_shown      timestamptz;
  v_ip         inet;
  v_ua         text := left(nullif(p_meta->>'userAgent', ''), 500);
BEGIN
  BEGIN
    v_from := nullif(btrim(p_meta->>'giftFrom'), '')::timestamptz;
  EXCEPTION WHEN others THEN
    v_from := NULL;
  END;
  IF v_from IS NULL OR v_from > now() THEN
    RAISE EXCEPTION 'not_yet';
  END IF;

  -- P3-R4: an order belongs to a signed-in account, and its buyer address is that account's.
  SELECT p.id, lower(btrim(p.email)) INTO v_profile, v_buyer FROM public.profiles p WHERE p.id = p_profile_id;
  IF v_profile IS NULL OR v_buyer IS NULL OR v_buyer = '' THEN
    RAISE EXCEPTION 'session_required';
  END IF;
  IF p_buyer_email IS NOT NULL AND lower(btrim(p_buyer_email)) IS DISTINCT FROM v_buyer THEN
    RAISE EXCEPTION 'invalid_buyer_email';
  END IF;

  -- validateGift's twin (pure, before any lock).
  IF jsonb_typeof(p_gift) IS DISTINCT FROM 'object'
     OR (p_gift->>'occasion') IS NULL
     OR (p_gift->>'occasion') NOT IN ('prezent', 'swieta', 'urodziny', 'walentynki')
     OR jsonb_typeof(p_gift->'occasion') <> 'string' THEN
    RAISE EXCEPTION 'invalid_gift';
  END IF;
  v_occasion := p_gift->>'occasion';
  v_dedication := public.registration_gift_text(p_gift->'dedication', 120);
  v_gift_from := public.registration_gift_text(p_gift->'from', 40);

  SELECT * INTO v_comp FROM public.competitions c WHERE c.category_id = p_category_id FOR KEY SHARE;
  IF NOT FOUND OR v_comp.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO v_rs FROM public.registration_settings rs WHERE rs.event_id = v_comp.event_id FOR SHARE;
  IF NOT FOUND OR v_rs.state = 'draft' THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF NOT v_rs.gift_vouchers_enabled THEN
    RAISE EXCEPTION 'gift_vouchers_off';
  END IF;
  -- Individual, paid (a free event, or a 0 zł price below, never sells one).
  -- Changed here (kids): a kids competition sells one too; a team competition never.
  IF v_comp.kind <> 'individual' OR v_rs.pricing_mode = 'free' THEN
    RAISE EXCEPTION 'not_eligible';
  END IF;
  -- The window is open and at least 7 days remain (every voucher is valid at least a week).
  IF v_rs.state <> 'published' OR v_rs.opens_at IS NULL OR v_rs.closes_at IS NULL
     OR now() < v_rs.opens_at OR v_rs.closes_at - now() < interval '7 days' THEN
    RAISE EXCEPTION 'closed';
  END IF;

  SELECT t.o_id, t.o_ends_on, t.o_label INTO v_tier, v_tier_ends, v_label
    FROM public.registration_current_tier(v_rs.event_id) t;
  v_price := public.registration_current_price(v_comp.category_id);
  IF v_price IS NULL THEN
    RAISE EXCEPTION 'no_price';
  END IF;
  IF v_price = 0 THEN
    RAISE EXCEPTION 'not_eligible';
  END IF;

  IF v_comp.taken + v_comp.held + 1 > v_comp.capacity THEN
    RAISE EXCEPTION 'full';
  END IF;

  -- At most two voucher orders awaiting payment per account and event.
  PERFORM pg_advisory_xact_lock(hashtext('create_voucher_order:' || v_profile::text || ':' || v_rs.event_id::text));
  IF (SELECT count(*) FROM public.orders o
       WHERE o.event_id = v_rs.event_id AND o.kind = 'voucher' AND o.status = 'pending'
         AND o.expires_at > now() AND o.buyer_profile_id = v_profile) >= 2 THEN
    RAISE EXCEPTION 'too_many_pending';
  END IF;

  IF p_displayed_total IS DISTINCT FROM v_price THEN
    RAISE EXCEPTION 'price_changed:%', v_price;
  END IF;

  BEGIN
    v_ip := nullif(p_meta->>'ip', '')::inet;
  EXCEPTION WHEN others THEN
    v_ip := NULL;
  END;
  -- Unpaid, it lapses after 24 h, and never later than a week before the close (when buying stops).
  v_expires := least(now() + interval '24 hours', v_rs.closes_at - interval '7 days');
  v_valid := public.registration_gift_valid_until(now(), v_rs.gift_voucher_days, v_rs.closes_at);
  -- Changed here (gift voucher, task 11 fix): the date the buyer ticked must be the date sold. A
  -- different Warsaw day (the page computed it before midnight, a clock off, a tampered request) is
  -- refused with the server's date, which the page shows for a new tick. Only the server's date is stored.
  BEGIN
    v_shown := nullif(btrim(p_meta->>'shownValidUntil'), '')::timestamptz;
  EXCEPTION WHEN others THEN
    v_shown := NULL;
  END;
  IF v_shown IS NULL
     OR ((v_shown - interval '1 microsecond') AT TIME ZONE 'Europe/Warsaw')::date
        IS DISTINCT FROM ((v_valid - interval '1 microsecond') AT TIME ZONE 'Europe/Warsaw')::date THEN
    RAISE EXCEPTION 'valid_until_changed:%', to_char(v_valid AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  END IF;

  INSERT INTO public.orders (
    event_id, kind, buyer_profile_id, buyer_email, buyer_name, status, entry_total, extras_total, donation,
    total, tier_id, expires_at, gift_category_id, gift_days, gift_occasion, gift_dedication, gift_from,
    gift_valid_until)
  VALUES (
    v_rs.event_id, 'voucher', v_profile, v_buyer, nullif(btrim(p_meta->>'buyerName'), ''), 'pending', v_price, 0, 0,
    v_price, v_tier, v_expires, v_comp.category_id, v_rs.gift_voucher_days, v_occasion, v_dedication, v_gift_from,
    -- Changed here (gift voucher, task 11 fix): the validity is fixed when the order is made.
    v_valid)
  RETURNING id INTO v_order;

  INSERT INTO public.order_lines (order_id, kind, registration_id, qty, amount, tier_label, tier_ends_on)
  VALUES (v_order, 'voucher', NULL, 1, v_price, v_label, v_tier_ends);

  INSERT INTO public.order_acceptances (order_id, kind, text_version, detail, ip, user_agent)
  VALUES (v_order, 'service_regulamin', p_meta->>'serviceRegulaminVersion', NULL, v_ip, v_ua),
         (v_order, 'gift_voucher_forfeit', p_meta->>'forfeitVersion',
          -- Changed here (gift voucher, task 11 fix): the server's date, equal to the ticked day (checked above).
          jsonb_build_object('validUntil', v_valid), v_ip, v_ua);

  RETURN jsonb_build_object('orderId', v_order, 'total', v_price, 'expiresAt', v_expires, 'validUntil', v_valid);
END $$;
REVOKE EXECUTE ON FUNCTION public.create_voucher_order(uuid, text, uuid, integer, jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_voucher_order(uuid, text, uuid, integer, jsonb, jsonb) TO service_role;

-- ---------------------------------------------------------------- registration_confirm_voucher (from 20261221233800)

CREATE OR REPLACE FUNCTION public.registration_confirm_voucher(p_order_id uuid, p_attempt_id uuid, p_txn text,
                                                    p_grosze integer, p_source text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  o          public.orders%ROWTYPE;
  c          public.competitions%ROWTYPE;
  rs         public.registration_settings%ROWTYPE;
  v_reason   text;
  v_refund   jsonb;
  v_until    timestamptz;
  v_id       uuid;
  v_conflict text;
  v_missing  boolean;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  SELECT * INTO c FROM public.competitions WHERE category_id = o.gift_category_id FOR UPDATE;
  -- Changed here (gift voucher, task 5): a competition that is not there any more is unavailable
  -- (refunded), never an IPN error retried for ever.
  v_missing := NOT FOUND;
  SELECT * INTO rs FROM public.registration_settings WHERE event_id = o.event_id FOR SHARE;

  -- Every voucher is valid at least a week (owner decision 2026-12-20): buying stops 7 days before
  -- the close, and a payment is accepted up to 5 minutes after that (confirm_order's D3-7 grace).
  v_reason := CASE
    -- Changed here (kids): a kids competition issues its voucher like any other individual one.
    WHEN v_missing OR c.hidden_at IS NOT NULL OR c.kind <> 'individual'
      OR rs.state IS DISTINCT FROM 'published' THEN 'unavailable'
    WHEN rs.closes_at IS NULL
      OR now() > rs.closes_at - interval '7 days' + interval '5 minutes' THEN 'closed'
    -- Changed here (hardening): an expired order paid after the validity it fixed would issue a
    -- voucher already past its date; the payment comes back in full instead.
    WHEN now() >= o.gift_valid_until THEN 'gift_expired'
    -- Changed here (sec L2): the close moved before the validity the buyer accepted (an expired order,
    -- which check_locks does not count, paid late): no voucher shorter than the date of the forfeit
    -- tick; the payment comes back in full.
    -- Changed here (close_moved): its own reason, so the refund e-mail does not blame the 7-day cut.
    WHEN rs.closes_at < o.gift_valid_until THEN 'close_moved'
    WHEN c.taken + c.held + 1 > c.capacity THEN 'full'
  END;
  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, p_attempt_id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.competitions SET held = held + 1 WHERE category_id = c.category_id;
  -- Changed here (gift voucher, task 11 fix): the validity the order fixed (the date the buyer ticked),
  -- not recomputed at payment, so a payment after midnight does not move it; never past the close
  -- (a close earlier than it is refunded above, sec L2, so least() keeps the order's date).
  v_until := least(o.gift_valid_until, rs.closes_at);

  -- A code taken already in this event (40 random bits: practically never) is drawn again.
  FOR i IN 1 .. 5 LOOP
    BEGIN
      INSERT INTO public.vouchers (event_id, code, percent, max_uses, valid_until, gift_order_id, holds_slot)
      VALUES (o.event_id, public.registration_gift_code(o.event_id), 100, 1, v_until, o.id, true)
      RETURNING id INTO v_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_conflict = CONSTRAINT_NAME;
      IF v_conflict IS DISTINCT FROM 'vouchers_event_code_key' OR i = 5 THEN
        RAISE;
      END IF;
    END;
  END LOOP;
  INSERT INTO public.voucher_competitions (voucher_id, category_id) VALUES (v_id, o.gift_category_id);

  UPDATE public.orders SET status = 'paid', paid_at = now(), paid_transaction_id = p_txn
   WHERE id = o.id AND status IN ('pending', 'expired');
  RETURN jsonb_build_object('outcome', 'voucher_issued', 'orderId', o.id, 'voucherId', v_id);
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_confirm_voucher(uuid, uuid, text, integer, text)
  FROM public, anon, authenticated, service_role;
