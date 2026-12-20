-- Gift voucher („Voucher w prezencie”), task 2: buying.
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md („Buying”).
--
--   * registration_gift_valid_until: when a voucher paid at a moment stops working (the Warsaw
--     midnight after the Warsaw day of paid + days, never later than the registration close). The JS
--     twin is giftValidUntil in supabase/functions/_shared/registration/giftVouchers.js
--     (tests/registration/gift-voucher-parity.test.js).
--   * create_voucher_order: a pending voucher order (orders.kind 'voucher'), its one voucher line and
--     the two order_acceptances ticks. Like any order awaiting payment it claims nothing: the place is
--     held when the payment is confirmed (task 3).
--
-- New functions only: nothing is recreated. Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- registration_gift_valid_until

-- Days are added as 24 h each (the session runs in UTC whatever the caller's TimeZone, so the result
-- never depends on it), then the Warsaw day is taken and the next Warsaw midnight is the exclusive end.
CREATE FUNCTION public.registration_gift_valid_until(p_paid_at timestamptz, p_days integer, p_closes_at timestamptz)
  RETURNS timestamptz
  LANGUAGE sql
  STABLE
  SET search_path = ''
  SET "TimeZone" = 'UTC'
AS $$
  SELECT least((((p_paid_at + make_interval(days => p_days)) AT TIME ZONE 'Europe/Warsaw')::date + 1)::timestamp
               AT TIME ZONE 'Europe/Warsaw', p_closes_at)
$$;
REVOKE EXECUTE ON FUNCTION public.registration_gift_valid_until(timestamptz, integer, timestamptz)
  FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- registration_gift_text

-- Internal: validateGift's text rule for the dedication and „Od kogo” → the trimmed text, NULL for a
-- missing or empty one, or the exception 'invalid_gift'. JS's String.prototype.trim set is trimmed;
-- a C0/C1 control character, DEL, U+2028 or U+2029 left inside is refused; the length counts code
-- points (char_length in a UTF8 database), as validateGift's [...s].length does.
CREATE FUNCTION public.registration_gift_text(p_value jsonb, p_max integer) RETURNS text
  LANGUAGE plpgsql
  IMMUTABLE
  SET search_path = ''
AS $$
DECLARE
  v text;
BEGIN
  IF p_value IS NULL OR jsonb_typeof(p_value) = 'null' THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_value) <> 'string' THEN
    RAISE EXCEPTION 'invalid_gift';
  END IF;
  v := regexp_replace(p_value #>> '{}',
         '^[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+|[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+$',
         '', 'g');
  IF v = '' THEN
    RETURN NULL;
  END IF;
  IF v ~ '[\u0001-\u001F\u007F-\u009F\u2028\u2029]' OR char_length(v) > p_max THEN
    RAISE EXCEPTION 'invalid_gift';
  END IF;
  RETURN v;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_gift_text(jsonb, integer) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- create_voucher_order

-- p_gift = { occasion, dedication?, from? }
-- p_meta = { buyerName, ip, userAgent, serviceRegulaminVersion, forfeitVersion, shownValidUntil, giftFrom }
--   giftFrom is GIFT_VOUCHERS_FROM (giftVouchers.js), passed by create-voucher-order: the SQL holds no
--   copy of the date. Missing, unparsable or later than now() → not_yet, checked first.
-- → { orderId, total, expiresAt, validUntil } (validUntil: registration_gift_valid_until(now(), …),
--   what the page shows next to the forfeit sentence).
-- Lock order (pricing-vouchers-transfers.md): the competition (FOR KEY SHARE), the settings (FOR
-- SHARE), then the per-buyer advisory lock. The limit check is not the authority (nothing is claimed
-- while the order is pending, P3-R15): the claim at confirmation is.
CREATE FUNCTION public.create_voucher_order(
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
  -- Individual, adult, paid (a free event, or a 0 zł price below, never sells one).
  IF v_comp.kind <> 'individual' OR v_comp.is_kids OR v_rs.pricing_mode = 'free' THEN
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

  INSERT INTO public.orders (
    event_id, kind, buyer_profile_id, buyer_email, buyer_name, status, entry_total, extras_total, donation,
    total, tier_id, expires_at, gift_category_id, gift_days, gift_occasion, gift_dedication, gift_from)
  VALUES (
    v_rs.event_id, 'voucher', v_profile, v_buyer, nullif(btrim(p_meta->>'buyerName'), ''), 'pending', v_price, 0, 0,
    v_price, v_tier, v_expires, v_comp.category_id, v_rs.gift_voucher_days, v_occasion, v_dedication, v_gift_from)
  RETURNING id INTO v_order;

  INSERT INTO public.order_lines (order_id, kind, registration_id, qty, amount, tier_label, tier_ends_on)
  VALUES (v_order, 'voucher', NULL, 1, v_price, v_label, v_tier_ends);

  INSERT INTO public.order_acceptances (order_id, kind, text_version, detail, ip, user_agent)
  VALUES (v_order, 'service_regulamin', p_meta->>'serviceRegulaminVersion', NULL, v_ip, v_ua),
         (v_order, 'gift_voucher_forfeit', p_meta->>'forfeitVersion',
          jsonb_build_object('validUntil', p_meta->>'shownValidUntil'), v_ip, v_ua);

  RETURN jsonb_build_object('orderId', v_order, 'total', v_price, 'expiresAt', v_expires, 'validUntil', v_valid);
END $$;
REVOKE EXECUTE ON FUNCTION public.create_voucher_order(uuid, text, uuid, integer, jsonb, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_voucher_order(uuid, text, uuid, integer, jsonb, jsonb) TO service_role;
