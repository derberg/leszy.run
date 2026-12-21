-- Gift voucher („Voucher w prezencie”), task 5: redeeming a gift voucher's code moves the place it
-- holds into a taken one (competitions.held − 1, taken + 1) when the redeeming entry is confirmed.
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md („Redeeming”, „Slot hold”).
--
--   * registration_redeem_gift_holds (new, internal): the hold moves and the voucher is spent
--     (holds_slot false, redeemed_at). Competitions before vouchers.
--   * A 0 zł order (create_order's free path) redeems at once; a paid one keeps the hold while it
--     waits (create_order's full check subtracts the order's own holds, as registration_order_fits
--     does) and redeems at payment (registration_claim_order), a late payment of an expired order too.
--   * registration_reclaim_cart refuses a gift voucher that expired or lost its hold to a refund
--     meanwhile: the late payment is refunded (reason voucher), never confirmed on it.
--   * release_registration_vouchers never gives a spent gift voucher's use back (cancel_registration,
--     organizer refunds and unpaid-order releases all go through it).
--   * registration_confirm_voucher: a missing competition is 'unavailable' (refunded).
--
-- Recreated from their latest bodies, changed only where marked `Changed here (gift voucher)`:
--   create_order                   from 20261124120000_competition_change_settle.sql
--   registration_claim_order       from 20261118110000_paid_offline.sql
--   registration_reclaim_cart      from 20261103130000_registration_cart_release.sql
--   release_registration_vouchers  from 20261103120000_registration_cart_rpcs.sql
--   registration_confirm_voucher   from 20261221120000_gift_voucher_confirm.sql
-- CREATE OR REPLACE keeps their grants. Supabase-only tables: no Drizzle migration.
--
-- Lock order (pricing-vouchers-transfers.md): create_order holds the competitions and the settings
-- (registration_group_lock) and its advisory lock before the vouchers; confirm_order holds the order,
-- the attempt, the competitions and the settings before registration_claim_order locks the vouchers.

-- ---------------------------------------------------------------- registration_redeem_gift_holds

-- Internal. The gift vouchers' held places become their entries' (spec „Redeeming”): for each voucher
-- still holding a place, holds_slot false and redeemed_at now() (spent for good), and its competition's
-- held − 1; the caller then claims the place (taken + 1). A voucher without holds_slot (redeemed,
-- expired, refunded) is skipped: its entry, if any, needs a free place. Lock order, competitions before
-- vouchers: (1) the vouchers' competitions in category_id order (a no-op re-lock where the caller holds
-- them), (2) the vouchers in id order. Every path that moves a hold takes this order
-- (registration_confirm_voucher, expire_gift_vouchers, finish_organizer_refund).
CREATE FUNCTION public.registration_redeem_gift_holds(p_voucher_ids uuid[]) RETURNS void
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  v record;
BEGIN
  IF coalesce(cardinality(p_voucher_ids), 0) = 0 THEN
    RETURN;
  END IF;
  -- Only a gift voucher's competition (its one link, never re-pointed) is locked here.
  PERFORM 1 FROM public.competitions c
   WHERE c.category_id IN (SELECT vc.category_id FROM public.voucher_competitions vc
                            JOIN public.vouchers x ON x.id = vc.voucher_id
                           WHERE vc.voucher_id = ANY (p_voucher_ids) AND x.gift_order_id IS NOT NULL)
   ORDER BY c.category_id
     FOR UPDATE;
  FOR v IN
    SELECT x.id, x.holds_slot FROM public.vouchers x
     WHERE x.id = ANY (p_voucher_ids) AND x.gift_order_id IS NOT NULL
     ORDER BY x.id
       FOR UPDATE
  LOOP
    CONTINUE WHEN NOT v.holds_slot;
    UPDATE public.vouchers SET holds_slot = false, redeemed_at = now() WHERE id = v.id;
    UPDATE public.competitions SET held = held - 1
     WHERE category_id = (SELECT vc.category_id FROM public.voucher_competitions vc WHERE vc.voucher_id = v.id);
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_redeem_gift_holds(uuid[]) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- create_order (from 20261124120000)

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

-- ---------------------------------------------------------------- registration_claim_order (from 20261118110000)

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

-- ---------------------------------------------------------------- registration_reclaim_cart (from 20261103130000)

CREATE OR REPLACE FUNCTION public.registration_reclaim_cart(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  u record;
BEGIN
  FOR u IN
    SELECT r.voucher_id, count(*)::integer AS n
      FROM public.registrations r
     WHERE r.order_id = p_order_id AND r.status = 'expired' AND r.voucher_id IS NOT NULL
     GROUP BY r.voucher_id ORDER BY r.voucher_id
  LOOP
    -- By the stored id: valid_until and disabled_at no longer matter, max_uses still does.
    -- Changed here (gift voucher): a gift voucher also needs its place, under this row lock: refused
    -- when it expired (expired_at) or its hold was released by a refund (no hold, never redeemed).
    -- An order is never confirmed on such a voucher; the caller refunds it (reason voucher).
    UPDATE public.vouchers AS x SET used = x.used + u.n
     WHERE x.id = u.voucher_id AND x.used + u.n <= x.max_uses
       AND (x.gift_order_id IS NULL
            OR NOT (x.expired_at IS NOT NULL OR (NOT x.holds_slot AND x.redeemed_at IS NULL)));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'voucher';
    END IF;
  END LOOP;
  FOR u IN
    SELECT l.extra_variant_id, sum(l.qty)::integer AS n
      FROM public.order_lines l
     WHERE l.order_id = p_order_id AND l.kind = 'extra'
     GROUP BY l.extra_variant_id ORDER BY l.extra_variant_id
  LOOP
    IF NOT public.claim_extra_stock(u.extra_variant_id, u.n) THEN
      RAISE EXCEPTION 'stock';
    END IF;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_reclaim_cart(uuid) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- release_registration_vouchers (from 20261103120000)

CREATE OR REPLACE FUNCTION public.release_registration_vouchers(p_registration_ids uuid[]) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  u record;
BEGIN
  FOR u IN
    SELECT r.voucher_id, count(*)::integer AS n
      FROM public.registrations r
     WHERE r.id = ANY (p_registration_ids) AND r.voucher_id IS NOT NULL
     GROUP BY r.voucher_id ORDER BY r.voucher_id
  LOOP
    -- Changed here (gift voucher): a spent gift voucher (its entry was confirmed) is never revived.
    UPDATE public.vouchers AS v SET used = v.used - u.n WHERE v.id = u.voucher_id AND v.redeemed_at IS NULL;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.release_registration_vouchers(uuid[]) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_registration_vouchers(uuid[]) TO service_role;

-- ---------------------------------------------------------------- registration_confirm_voucher (from 20261221120000)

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
    WHEN v_missing OR c.hidden_at IS NOT NULL OR c.kind <> 'individual' OR c.is_kids
      OR rs.state IS DISTINCT FROM 'published' THEN 'unavailable'
    WHEN rs.closes_at IS NULL
      OR now() > rs.closes_at - interval '7 days' + interval '5 minutes' THEN 'closed'
    WHEN c.taken + c.held + 1 > c.capacity THEN 'full'
  END;
  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, p_attempt_id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.competitions SET held = held + 1 WHERE category_id = c.category_id;
  v_until := public.registration_gift_valid_until(now(), o.gift_days, rs.closes_at);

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
