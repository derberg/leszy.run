-- Gift voucher („Voucher w prezencie”), dual review fix 1: the lock order
-- (pricing-vouchers-transfers.md: competitions before vouchers, the vouchers by id) on three paths.
--
--   * expire_gift_vouchers locked a competition, then its voucher, then the next competition (a
--     competitions lock after a vouchers lock, the vouchers not in id order). It now locks every due
--     voucher's competition in one ascending statement, then the due vouchers in ascending id, then
--     re-checks and expires each under its lock.
--   * create_order's 0 zł path redeemed the gift vouchers (locking them) before
--     registration_claim_voucher_at locked the ordinary codes of the same order, so a gift voucher was
--     locked before a lower-id ordinary code. Every voucher of the order is now locked first, in one
--     ascending statement (its competitions are already held by registration_group_lock).
--   * registration_claim_order on an expired order did the same (registration_redeem_gift_holds, then
--     registration_reclaim_cart's ordinary codes). Every voucher it takes is now locked first, in one
--     ascending statement (confirm_order holds the order's competitions before calling it).
--
-- Recreated from their latest bodies, changed only where marked `Changed here (lock order)`:
--   expire_gift_vouchers      from 20261221150000_gift_voucher_expiry.sql
--   create_order              from 20261221140000_gift_voucher_redeem.sql
--   registration_claim_order  from 20261221140000_gift_voucher_redeem.sql
-- CREATE OR REPLACE keeps their grants. Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- expire_gift_vouchers (from 20261221150000)

-- → how many vouchers expired. Changed here (lock order): (1) the due vouchers' competitions, one
-- statement in category_id order; (2) the due vouchers of those competitions, one statement in id
-- order (a voucher a redemption won meanwhile no longer matches and is not locked); (3) each is
-- re-checked under its lock and expired.
CREATE OR REPLACE FUNCTION public.expire_gift_vouchers(p_now timestamptz DEFAULT now()) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_cats uuid[];
  v_ids  uuid[];
  v_id   uuid;
  v      record;
  n      integer := 0;
BEGIN
  v_cats := ARRAY(
    SELECT DISTINCT vc.category_id
      FROM public.vouchers x
      JOIN public.voucher_competitions vc ON vc.voucher_id = x.id
     WHERE x.gift_order_id IS NOT NULL AND x.holds_slot AND x.used = 0 AND x.valid_until <= p_now);
  IF cardinality(v_cats) = 0 THEN
    RETURN 0;
  END IF;
  PERFORM 1 FROM public.competitions c WHERE c.category_id = ANY (v_cats) ORDER BY c.category_id FOR UPDATE;
  v_ids := ARRAY(
    SELECT x.id
      FROM public.vouchers x
      JOIN public.voucher_competitions vc ON vc.voucher_id = x.id
     WHERE x.gift_order_id IS NOT NULL AND x.holds_slot AND x.used = 0 AND x.valid_until <= p_now
       AND vc.category_id = ANY (v_cats)
     ORDER BY x.id
       FOR UPDATE OF x);
  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT x.holds_slot, x.used, x.valid_until, vc.category_id INTO v
      FROM public.vouchers x JOIN public.voucher_competitions vc ON vc.voucher_id = x.id
     WHERE x.id = v_id;
    CONTINUE WHEN NOT (v.holds_slot AND v.used = 0 AND v.valid_until <= p_now);
    UPDATE public.vouchers
       SET holds_slot = false, expired_at = p_now, disabled_at = coalesce(disabled_at, p_now)
     WHERE id = v_id;
    UPDATE public.competitions SET held = held - 1 WHERE category_id = v.category_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION public.expire_gift_vouchers(timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_gift_vouchers(timestamptz) TO service_role;

-- ---------------------------------------------------------------- create_order (from 20261221140000)

CREATE OR REPLACE FUNCTION public.create_order(
  p_people jsonb, p_profile_id uuid, p_buyer_email text,
  p_displayed_total integer, p_meta jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v_lock      record;
  v_rs        public.registration_settings%ROWTYPE;
  v_cats      uuid[];
  v_tier      uuid;
  v_tier_ends date;
  v_label     text;
  v_prices    jsonb := '{}'::jsonb;
  v_price     integer;
  v_entry     bigint := 0;
  v_total     bigint;
  v_free      boolean;
  v_buyer     text;
  v_profile   uuid;
  v_name      text;
  v_order     uuid;
  v_expires   timestamptz;
  v_person    jsonb;
  v_idx       bigint;
  v_reg       uuid;
  v_regs      uuid[] := '{}';
  v_out       jsonb := '[]'::jsonb;
  v_ip        inet;
  v_ua        text := left(nullif(p_meta->>'userAgent', ''), 500);
  u           record;
  v_n         integer;
  v_cat       uuid[];
  v_list      integer[];
  v_code      text[];
  v_vid       uuid[];
  v_pct       integer[];
  v_partner   uuid[];
  v_voucher   public.vouchers%ROWTYPE;
  v_refusal   text;
  v_claim     record;
  v_items     jsonb;
  v_x         jsonb;
  v_extras    bigint := 0;
  v_donation  integer;
BEGIN
  IF jsonb_typeof(p_people) IS DISTINCT FROM 'array' OR jsonb_array_length(p_people) = 0 THEN
    RAISE EXCEPTION 'invalid_people';
  END IF;

  -- P3-R4: an order belongs to a signed-in account, and its buyer address is that
  -- account's address. p_buyer_email is only checked against it.
  SELECT p.id, lower(btrim(p.email)) INTO v_profile, v_buyer FROM public.profiles p WHERE p.id = p_profile_id;
  IF v_profile IS NULL OR v_buyer IS NULL OR v_buyer = '' THEN
    RAISE EXCEPTION 'session_required';
  END IF;
  IF p_buyer_email IS NOT NULL AND lower(btrim(p_buyer_email)) IS DISTINCT FROM v_buyer THEN
    RAISE EXCEPTION 'invalid_buyer_email';
  END IF;

  -- D3-1: the competitions (category_id order), then the settings.
  SELECT * INTO v_lock FROM public.registration_group_lock(p_people, p_meta);
  v_rs := v_lock.o_settings;
  v_cats := v_lock.o_cats;
  IF EXISTS (SELECT 1 FROM public.competitions c WHERE c.category_id = ANY (v_cats) AND c.kind = 'team') THEN
    RAISE EXCEPTION 'team_competition';
  END IF;

  -- Plain reads from here to the claims: the donation, the extras, the codes.
  v_n := jsonb_array_length(p_people);
  v_donation := public.registration_donation(v_rs, p_meta);
  v_items := public.registration_extra_items(v_rs, p_people);
  -- Ruling 7: a free event takes an order only for extras or a donation.
  IF v_rs.pricing_mode = 'free' AND jsonb_array_length(v_items) = 0 AND v_donation = 0 THEN
    RAISE EXCEPTION 'free_event';
  END IF;

  -- The current tier; every person at their own competition's price in it (0 on a free event).
  -- v_prices is keyed by the canonical uuid text, so every lookup casts the person's
  -- categoryId through uuid (an uppercase id prices like a lowercase one).
  IF v_rs.pricing_mode <> 'free' THEN
    SELECT t.o_id, t.o_ends_on, t.o_label INTO v_tier, v_tier_ends, v_label
      FROM public.registration_current_tier(v_rs.event_id) t;
  END IF;
  FOR u IN SELECT c AS category_id FROM unnest(v_cats) AS c LOOP
    v_price := CASE WHEN v_rs.pricing_mode = 'free' THEN 0 ELSE public.registration_current_price(u.category_id) END;
    IF v_price IS NULL THEN
      RAISE EXCEPTION 'no_price';
    END IF;
    v_prices := v_prices || jsonb_build_object(u.category_id::text, v_price);
  END LOOP;

  v_cat := array_fill(NULL::uuid, ARRAY[v_n]);
  v_list := array_fill(NULL::integer, ARRAY[v_n]);
  v_code := array_fill(NULL::text, ARRAY[v_n]);
  v_vid := array_fill(NULL::uuid, ARRAY[v_n]);
  v_pct := array_fill(NULL::integer, ARRAY[v_n]);
  v_partner := array_fill(NULL::uuid, ARRAY[v_n]);
  FOR v_person, v_idx IN SELECT value, ordinality FROM jsonb_array_elements(p_people) WITH ORDINALITY LOOP
    v_cat[v_idx] := (v_person->>'categoryId')::uuid;
    v_list[v_idx] := (v_prices->>(v_cat[v_idx]::text))::integer;
    CONTINUE WHEN nullif(btrim(v_person->>'voucherCode'), '') IS NULL;
    v_code[v_idx] := public.registration_normalize_code(v_person->>'voucherCode');
    v_voucher := NULL;
    IF v_code[v_idx] IS NOT NULL THEN
      SELECT * INTO v_voucher FROM public.vouchers x WHERE x.event_id = v_rs.event_id AND x.code = v_code[v_idx];
    END IF;
    v_refusal := public.registration_voucher_refusal(v_voucher, v_cat[v_idx]);
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%:%', v_refusal, v_idx - 1;
    END IF;
    -- A code discounts nothing on a 0 zł entry: refused, so no use is spent and no partner credited.
    IF v_list[v_idx] = 0 THEN
      RAISE EXCEPTION 'voucher_not_applicable:%', v_idx - 1;
    END IF;
    v_vid[v_idx] := v_voucher.id;
    v_pct[v_idx] := v_voucher.percent;
  END LOOP;

  FOR v_idx IN 1 .. v_n LOOP
    v_entry := v_entry + public.registration_discounted_price(v_list[v_idx], v_pct[v_idx]);
  END LOOP;
  SELECT coalesce(sum((x->>'price')::bigint * (x->>'qty')::bigint), 0) INTO v_extras FROM jsonb_array_elements(v_items) x;
  v_total := v_entry + v_extras + v_donation;
  IF v_total > 99999999 THEN
    RAISE EXCEPTION 'invalid_amount:total' USING ERRCODE = '22023';
  END IF;
  v_free := v_total = 0;

  -- Spec 14.10: online payment stops an hour before registration closes.
  IF NOT v_free AND now() >= v_rs.closes_at - interval '1 hour' THEN
    RAISE EXCEPTION 'paying_closed';
  END IF;

  -- At most two payable orders per account and event; a group is one order.
  PERFORM pg_advisory_xact_lock(hashtext('create_order:' || v_profile::text || ':' || v_rs.event_id::text));
  IF (SELECT count(*) FROM public.orders o
       WHERE o.event_id = v_rs.event_id AND o.status = 'pending' AND o.expires_at > now()
         AND o.buyer_profile_id = v_profile AND o.kind = 'registration') >= 2 THEN
    RAISE EXCEPTION 'too_many_pending';
  END IF;

  IF p_displayed_total IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'price_changed:%', v_total;
  END IF;

  -- P3-R15: an order waiting for payment claims nothing; it is refused when the paid
  -- entries plus the group's people in a competition pass its limit. A 0 zł order is
  -- confirmed here, so it claims now, as register_free does.
  IF v_free THEN
    -- Changed here (gift voucher): a gift voucher's held place becomes this entry's (held − 1) before
    -- the claim (taken + 1), so redeeming it never needs a free place. Its competition is already
    -- locked (registration_group_lock); the vouchers are locked next, as the order says.
    -- Changed here (lock order): every voucher of the order, gift and ordinary, in one ascending
    -- statement before any of them is redeemed or claimed (registration_redeem_gift_holds and
    -- registration_claim_voucher_at below then re-lock rows this transaction holds).
    PERFORM 1 FROM public.vouchers v WHERE v.id = ANY (v_vid) ORDER BY v.id FOR UPDATE;
    PERFORM public.registration_redeem_gift_holds(ARRAY(
      SELECT v.id FROM public.vouchers v
       WHERE v.id = ANY (v_vid) AND v.gift_order_id IS NOT NULL ORDER BY v.id));
    PERFORM public.registration_group_claim(p_people);
  ELSE
    -- Changed here (gift voucher): taken + held, less the places this order's own gift vouchers hold
    -- (a plain read, as registration_order_fits counts them): such a person uses that hold.
    FOR u IN
      SELECT c.category_id FROM public.competitions c
        JOIN (SELECT (e->>'categoryId')::uuid AS category_id, count(*) AS n
                FROM jsonb_array_elements(p_people) AS e GROUP BY 1) g ON g.category_id = c.category_id
        LEFT JOIN (SELECT v_cat[i] AS category_id, count(*) AS n
                     FROM generate_series(1, v_n) AS i
                     JOIN public.vouchers v ON v.id = v_vid[i]
                    WHERE v.gift_order_id IS NOT NULL AND v.holds_slot
                    GROUP BY 1) h ON h.category_id = c.category_id
       WHERE c.taken + c.held + g.n - coalesce(h.n, 0) > c.capacity
       ORDER BY c.category_id LIMIT 1
    LOOP
      RAISE EXCEPTION 'full:%', u.category_id;
    END LOOP;
  END IF;

  -- The voucher uses, in voucher-id order, then person order.
  FOR u IN SELECT t.i::integer AS i FROM unnest(v_vid) WITH ORDINALITY AS t(vid, i)
            WHERE t.vid IS NOT NULL ORDER BY t.vid, t.i LOOP
    SELECT * INTO v_claim FROM public.registration_claim_voucher_at(v_rs.event_id, v_vid[u.i], v_code[u.i], v_cat[u.i], u.i - 1);
    v_vid[u.i] := v_claim.o_id;
    v_pct[u.i] := v_claim.o_percent;
    v_partner[u.i] := v_claim.o_partner_id;
  END LOOP;
  -- A percent edited between the read and the claim re-prices the order.
  IF (SELECT sum(public.registration_discounted_price(v_list[i], v_pct[i])) FROM generate_series(1, v_n) i) <> v_entry THEN
    RAISE EXCEPTION 'price_changed:%',
      (SELECT sum(public.registration_discounted_price(v_list[i], v_pct[i])) FROM generate_series(1, v_n) i)
      + v_extras + v_donation;
  END IF;

  -- The stock, in variant-id order.
  PERFORM public.registration_claim_extras(v_items);

  v_expires := CASE WHEN v_rs.payment_window_until_close THEN v_rs.closes_at
                    ELSE least(now() + make_interval(hours => v_rs.payment_window_hours), v_rs.closes_at) END;
  INSERT INTO public.orders (
    event_id, buyer_profile_id, buyer_email, status, entry_total, extras_total, donation,
    total, tier_id, expires_at, paid_at)
  VALUES (
    v_rs.event_id, v_profile, v_buyer, CASE WHEN v_free THEN 'paid' ELSE 'pending' END, v_entry, v_extras, v_donation,
    v_total, v_tier, v_expires, CASE WHEN v_free THEN now() END)
  RETURNING id INTO v_order;

  BEGIN
    v_ip := nullif(p_meta->>'ip', '')::inet;
  EXCEPTION WHEN others THEN
    v_ip := NULL;
  END;
  v_name := coalesce(nullif(btrim(p_meta->>'buyerName'), ''),
                     (SELECT btrim(concat_ws(' ', e->>'firstName', e->>'lastName'))
                        FROM jsonb_array_elements(p_people) e WHERE e->>'role' = 'self' LIMIT 1));

  FOR v_person, v_idx IN SELECT value, ordinality FROM jsonb_array_elements(p_people) WITH ORDINALITY LOOP
    v_price := public.registration_discounted_price(v_list[v_idx], v_pct[v_idx]);
    v_reg := public.registration_group_insert(v_rs, v_person, (v_idx - 1)::integer, v_profile, v_buyer, v_name,
                                              v_order, CASE WHEN v_free THEN 'confirmed' ELSE 'pending_payment' END,
                                              v_price, v_ip, v_ua, v_list[v_idx], v_vid[v_idx], v_partner[v_idx]);
    INSERT INTO public.order_lines (order_id, kind, registration_id, qty, amount, tier_label, tier_ends_on)
    VALUES (v_order, 'entry', v_reg, 1, v_price, v_label, v_tier_ends);
    v_regs := v_regs || v_reg;
  END LOOP;

  FOR v_x IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    INSERT INTO public.order_lines (order_id, kind, registration_id, extra_variant_id, qty, amount)
    VALUES (v_order, 'extra', v_regs[(v_x->>'i')::integer + 1], (v_x->>'variantId')::uuid, (v_x->>'qty')::integer,
            (v_x->>'price')::integer * (v_x->>'qty')::integer);
  END LOOP;
  IF v_donation > 0 THEN
    INSERT INTO public.order_lines (order_id, kind, registration_id, qty, amount)
    VALUES (v_order, 'donation', NULL, 1, v_donation);
  END IF;

  FOR v_person, v_idx IN SELECT value, ordinality FROM jsonb_array_elements(p_people) WITH ORDINALITY LOOP
    v_out := v_out || jsonb_build_object(
      'id', v_regs[v_idx], 'index', v_idx - 1, 'role', v_person->>'role',
      'categoryId', (v_person->>'categoryId')::uuid,
      'participantId', CASE WHEN v_free THEN public.insert_registration_participant(v_regs[v_idx]) END);
  END LOOP;

  RETURN jsonb_build_object(
    'orderId', v_order,
    'status', CASE WHEN v_free THEN 'paid' ELSE 'pending' END,
    'total', v_total,
    'amounts', jsonb_build_object(
      'entryTotal', v_entry, 'extrasTotal', v_extras, 'donation', v_donation, 'total', v_total),
    'expiresAt', v_expires,
    'registrations', v_out);
END $$;

-- ---------------------------------------------------------------- registration_claim_order (from 20261221140000)

CREATE OR REPLACE FUNCTION public.registration_claim_order(p_order_id uuid, p_status text) RETURNS text
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  u record;
BEGIN
  -- Ruling 8's order: a duplicate before full, voucher and stock. Only an expired order's rows are
  -- out of the live unique indexes; a plain read with their keys (e-mail per event, and a child's
  -- name and birth date) finds a live entry made meanwhile. No lock: the flip below decides a race.
  IF p_status = 'expired' AND EXISTS (
       SELECT 1 FROM public.registrations r
         JOIN public.registrations x
           ON x.event_id = r.event_id AND x.id <> r.id AND x.status IN ('pending_payment', 'confirmed')
        WHERE r.order_id = p_order_id AND r.status = 'expired'
          AND ((r.email IS NOT NULL AND x.email IS NOT NULL AND lower(x.email) = lower(r.email))
            OR (r.email IS NULL AND x.email IS NULL AND x.birth_date = r.birth_date
                AND lower(btrim(x.first_name)) = lower(btrim(r.first_name))
                AND lower(btrim(x.last_name)) = lower(btrim(r.last_name))))) THEN
    RETURN 'duplicate';
  END IF;
  BEGIN
    -- Changed here (gift voucher): the order's gift vouchers that still hold a place give it to their
    -- entry first (held − 1; claim_competition_slots then takes it, taken + 1) and are spent
    -- (redeemed_at). A refusal below rolls this back with the rest. A voucher whose hold is gone
    -- (expired, refunded) is skipped: its entry needs a free place, and registration_reclaim_cart
    -- refuses it on an expired order.
    -- Changed here (lock order): every voucher this claim takes (the gift ones redeemed here and, on an
    -- expired order, the ordinary ones registration_reclaim_cart re-claims) in one ascending statement
    -- first. The caller (confirm_order) holds the order's competitions already.
    PERFORM 1 FROM public.vouchers v
     WHERE v.id IN (SELECT r.voucher_id FROM public.registrations r
                     WHERE r.order_id = p_order_id
                       AND r.status = CASE WHEN p_status = 'pending' THEN 'pending_payment' ELSE 'expired' END)
       AND (p_status = 'expired' OR v.gift_order_id IS NOT NULL)
     ORDER BY v.id
       FOR UPDATE;
    PERFORM public.registration_redeem_gift_holds(ARRAY(
      SELECT r.voucher_id FROM public.registrations r JOIN public.vouchers v ON v.id = r.voucher_id
       WHERE r.order_id = p_order_id
         AND r.status = CASE WHEN p_status = 'pending' THEN 'pending_payment' ELSE 'expired' END
         AND v.gift_order_id IS NOT NULL
       ORDER BY r.voucher_id));
    FOR u IN SELECT * FROM public.registration_slot_units(p_order_id,
               ARRAY[CASE WHEN p_status = 'pending' THEN 'pending_payment' ELSE 'expired' END]) LOOP
      IF public.claim_competition_slots(u.category_id, u.n) IS NULL THEN
        RAISE EXCEPTION 'full';
      END IF;
    END LOOP;
    IF p_status = 'expired' THEN
      PERFORM public.registration_reclaim_cart(p_order_id);
    END IF;
    UPDATE public.registrations SET status = 'confirmed'
     WHERE order_id = p_order_id AND status IN ('pending_payment', 'expired');
  EXCEPTION
    WHEN unique_violation THEN
      RETURN 'duplicate';
    WHEN raise_exception THEN
      IF SQLERRM NOT IN ('full', 'voucher', 'stock') THEN
        RAISE;
      END IF;
      RETURN SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_claim_order(uuid, text) FROM public, anon, authenticated, service_role;
