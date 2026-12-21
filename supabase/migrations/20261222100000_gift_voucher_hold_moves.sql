-- Gift voucher, security review M1: a paid gift voucher's held place can no longer be lost to an
-- overfilled competition.
--
--   * Redemption turns a hold into a taken place without a capacity test. registration_redeem_gift_holds
--     now moves each hold in one statement (UPDATE competitions SET held = held − 1, taken = taken + 1)
--     and returns how many it moved per competition; create_order's 0 zł path and
--     registration_claim_order claim a free place (claim_competition_slots) only for the order's other
--     entries. Before, they did held − 1 and then claim_competition_slots, which tests
--     taken + held + n <= capacity, so a competition some other path overfilled refused the voucher's
--     holder with `full` and the voucher expired without a refund.
--     The paid path's checks (create_order's full check, registration_order_fits) likewise ask for no
--     free place where every entry of the order in a competition brings its own held place.
--   * apply_transfer (the runner's transfer-accept and the organizer's transfer) refuses a move into
--     another competition without a free place there, held places counted: `full` when
--     taken + held + 1 > capacity. Until now the slot moved with no capacity check (§4.8, D7-14), which
--     is how a competition whose last places gift vouchers hold could be overfilled.
--
-- Lock order unchanged (pricing-vouchers-transfers.md): the competitions are locked by the callers in
-- one ascending statement (registration_group_lock, confirm_order, apply_transfer's step 3) before the
-- vouchers; registration_redeem_gift_holds re-locks the gift vouchers' competitions in category_id
-- order, then the vouchers in id order.
--
-- Recreated from their newest bodies, changed only where marked `Changed here (… sec M1)`:
--   registration_redeem_gift_holds  from 20261221140000_gift_voucher_redeem.sql (return type changes:
--                                   dropped and created again; internal, no grant)
--   create_order                    from 20261221230000_gift_voucher_lock_order.sql
--   registration_claim_order        from 20261221230000_gift_voucher_lock_order.sql
--   registration_order_fits         from 20261221130000_gift_voucher_capacity.sql
--   apply_transfer                  from 20261124120000_competition_change_settle.sql
-- Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- registration_redeem_gift_holds

-- Internal. The gift vouchers' held places become their entries' taken places: for each voucher still
-- holding a place, holds_slot false and redeemed_at now() (spent for good), and its competition's
-- held − 1, taken + 1 in one statement (no capacity test: the place was paid for and is already
-- counted). A voucher without holds_slot (redeemed, expired, refunded) is skipped: its entry, if any,
-- needs a free place, which the caller claims. → one row per competition: how many holds moved.
-- Lock order, competitions before vouchers: (1) the vouchers' competitions in category_id order (a no-op
-- re-lock where the caller holds them), (2) the vouchers in id order.
DROP FUNCTION public.registration_redeem_gift_holds(uuid[]);
CREATE FUNCTION public.registration_redeem_gift_holds(p_voucher_ids uuid[])
  RETURNS TABLE (o_category_id uuid, o_n integer)
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  v      record;
  v_cat  uuid;
  v_cats uuid[] := '{}';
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
    SELECT vc.category_id INTO v_cat FROM public.voucher_competitions vc WHERE vc.voucher_id = v.id;
    UPDATE public.vouchers SET holds_slot = false, redeemed_at = now() WHERE id = v.id;
    UPDATE public.competitions SET held = held - 1, taken = taken + 1 WHERE category_id = v_cat;
    v_cats := v_cats || v_cat;
  END LOOP;
  RETURN QUERY SELECT x, count(*)::integer FROM unnest(v_cats) AS t(x) GROUP BY x ORDER BY x;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_redeem_gift_holds(uuid[]) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- create_order (from 20261221230000)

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
  v_moved     jsonb;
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
    -- Changed here (hold moves, sec M1): registration_redeem_gift_holds turns each held place into a
    -- taken one in one statement (held − 1, taken + 1, no capacity test) and returns how many it moved
    -- per competition; only the other people of the order claim a free place, competition by
    -- competition in category_id order (rows registration_group_lock already holds).
    SELECT coalesce(jsonb_object_agg(h.o_category_id::text, h.o_n), '{}'::jsonb) INTO v_moved
      FROM public.registration_redeem_gift_holds(ARRAY(
        SELECT v.id FROM public.vouchers v
         WHERE v.id = ANY (v_vid) AND v.gift_order_id IS NOT NULL ORDER BY v.id)) AS h;
    FOR u IN
      SELECT g.category_id, g.n - coalesce((v_moved->>(g.category_id::text))::integer, 0) AS n
        FROM (SELECT (e->>'categoryId')::uuid AS category_id, count(*)::integer AS n
                FROM jsonb_array_elements(p_people) AS e GROUP BY 1) g
       ORDER BY g.category_id
    LOOP
      IF u.n > 0 AND public.claim_competition_slots(u.category_id, u.n) IS NULL THEN
        RAISE EXCEPTION 'full:%', u.category_id;
      END IF;
    END LOOP;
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
       -- Changed here (sec M1): a group whose every person in the competition brings a held place
       -- needs no free place there, even where the competition is over its limit.
       WHERE g.n - coalesce(h.n, 0) > 0 AND c.taken + c.held + g.n - coalesce(h.n, 0) > c.capacity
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
REVOKE EXECUTE ON FUNCTION public.create_order(jsonb, uuid, text, integer, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order(jsonb, uuid, text, integer, jsonb) TO service_role;

-- ---------------------------------------------------------------- registration_claim_order (from 20261221230000)

CREATE OR REPLACE FUNCTION public.registration_claim_order(p_order_id uuid, p_status text) RETURNS text
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  u       record;
  v_moved jsonb;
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
    -- Changed here (hold moves, sec M1): each held place becomes a taken one in one statement (held − 1,
    -- taken + 1, no capacity test), so a paid voucher redeems even in a competition some other path
    -- overfilled; only the order's other entries claim a free place.
    SELECT coalesce(jsonb_object_agg(h.o_category_id::text, h.o_n), '{}'::jsonb) INTO v_moved
      FROM public.registration_redeem_gift_holds(ARRAY(
        SELECT r.voucher_id FROM public.registrations r JOIN public.vouchers v ON v.id = r.voucher_id
         WHERE r.order_id = p_order_id
           AND r.status = CASE WHEN p_status = 'pending' THEN 'pending_payment' ELSE 'expired' END
           AND v.gift_order_id IS NOT NULL
         ORDER BY r.voucher_id)) AS h;
    FOR u IN SELECT * FROM public.registration_slot_units(p_order_id,
               ARRAY[CASE WHEN p_status = 'pending' THEN 'pending_payment' ELSE 'expired' END]) LOOP
      CONTINUE WHEN u.n - coalesce((v_moved->>(u.category_id::text))::integer, 0) <= 0;
      IF public.claim_competition_slots(u.category_id, u.n - coalesce((v_moved->>(u.category_id::text))::integer, 0)) IS NULL THEN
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

-- ---------------------------------------------------------------- registration_order_fits (from 20261221130000)

CREATE OR REPLACE FUNCTION public.registration_order_fits(p_order_id uuid) RETURNS boolean
  LANGUAGE sql
  STABLE
  SECURITY DEFINER
  SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.registration_slot_units(p_order_id, ARRAY['pending_payment']) u
      JOIN public.competitions c ON c.category_id = u.category_id
      -- Changed here (gift voucher): held places are not free, except the order's own: a person
      -- redeeming a gift voucher that still holds a place takes that place, not a free one.
      LEFT JOIN (SELECT r.category_id, count(*)::integer AS n
                   FROM public.registrations r
                   JOIN public.vouchers v ON v.id = r.voucher_id
                  WHERE r.order_id = p_order_id AND r.status = 'pending_payment'
                    AND v.gift_order_id IS NOT NULL AND v.holds_slot
                  GROUP BY r.category_id) h ON h.category_id = u.category_id
     -- Changed here (sec M1): entries that all bring a held place need no free place, even where the
     -- competition is over its limit (their holds become taken places at payment).
     WHERE u.n - coalesce(h.n, 0) > 0 AND c.taken + c.held + u.n - coalesce(h.n, 0) > c.capacity)
  -- Changed here: a surcharge claims one place in its target when it is paid.
  AND NOT EXISTS (
    SELECT 1 FROM public.orders o
      JOIN public.competitions c ON c.category_id = o.surcharge_to_category_id
     -- Changed here (gift voucher): counting the held places.
     WHERE o.id = p_order_id AND o.kind = 'surcharge' AND c.taken + c.held + 1 > c.capacity)
  -- Changed here (gift voucher): a voucher order holds one place in its competition when it is paid.
  AND NOT EXISTS (
    SELECT 1 FROM public.orders o
      JOIN public.competitions c ON c.category_id = o.gift_category_id
     WHERE o.id = p_order_id AND o.kind = 'voucher' AND c.taken + c.held + 1 > c.capacity)
$$;
REVOKE EXECUTE ON FUNCTION public.registration_order_fits(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registration_order_fits(uuid) TO service_role;

-- ---------------------------------------------------------------- apply_transfer (from 20261124120000)

CREATE OR REPLACE FUNCTION public.apply_transfer(p_registration_id uuid, p_person jsonb, p_category_id uuid,
                                      p_profile_id uuid, p_consent jsonb, p_kind text,
                                      p_actor uuid DEFAULT NULL, p_transfer_id uuid DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  c_live      constant text[] := ARRAY['pending_payment', 'confirmed'];
  r           public.registrations%ROWTYPE;
  v_rec       public.registrations%ROWTYPE;
  o           public.orders%ROWTYPE;
  v_rs        public.registration_settings%ROWTYPE;
  v_comp      public.competitions%ROWTYPE;
  v_team      public.teams%ROWTYPE;
  v_email     text := lower(btrim(p_person->>'email'));
  v_birth     date;
  v_rec_order uuid;
  v_orders    uuid[];
  v_cats      uuid[];
  v_price     integer;
  v_sent      uuid[];
  v_have      uuid[];
  v_ip        inet;
  v_ua        text := left(nullif(p_consent->>'userAgent', ''), 500);
  v_new       uuid;
  v_part      uuid;
  v_host      boolean := false;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('runner', 'organizer') THEN
    RAISE EXCEPTION 'invalid_kind';
  END IF;
  IF jsonb_typeof(p_person) IS DISTINCT FROM 'object'
     OR nullif(btrim(p_person->>'firstName'), '') IS NULL OR nullif(btrim(p_person->>'lastName'), '') IS NULL
     OR v_email IS NULL OR v_email = '' OR nullif(p_person->>'birthDate', '') IS NULL THEN
    RAISE EXCEPTION 'invalid_person';
  END IF;
  -- The shape transfers.to_email and the organizer's record need (m-4), refused before any work.
  IF char_length(v_email) > 254 OR v_email NOT LIKE '%_@_%' OR v_email ~ '\s' THEN
    RAISE EXCEPTION 'invalid_email';
  END IF;
  BEGIN
    v_birth := (p_person->>'birthDate')::date;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'invalid_person';
  END;

  -- Plain reads: what to lock.
  SELECT * INTO r FROM public.registrations WHERE id = p_registration_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT x.order_id INTO v_rec_order FROM public.registrations x
   WHERE x.event_id = r.event_id AND x.email IS NOT NULL AND lower(x.email) = v_email
     AND x.status = 'pending_payment' AND x.order_id IS NOT NULL
   LIMIT 1;

  -- 1. orders, by id. Changed here: with every surcharge order of the entry (made for it, or holding
  --    a surcharge line of it after an earlier transfer).
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_orders FROM (
    SELECT u.x FROM unnest(ARRAY[r.order_id, v_rec_order]) AS u(x)
    UNION SELECT y.id FROM public.orders y WHERE y.kind = 'surcharge' AND y.surcharge_registration_id = r.id
    UNION SELECT ol.order_id FROM public.order_lines ol WHERE ol.registration_id = r.id AND ol.kind = 'surcharge'
  ) AS s(x) WHERE x IS NOT NULL;
  PERFORM 1 FROM public.orders WHERE id = ANY (v_orders) ORDER BY id FOR UPDATE;
  -- 2. the old entry's lines.
  IF r.order_id IS NOT NULL THEN
    SELECT * INTO o FROM public.orders WHERE id = r.order_id;
    -- Changed here: with the entry's paid surcharge lines on other orders.
    PERFORM 1 FROM public.order_lines
     WHERE registration_id = r.id
       AND ((order_id = r.order_id AND kind IN ('entry', 'extra')) OR (order_id = ANY (v_orders) AND kind = 'surcharge'))
     ORDER BY id FOR UPDATE;
  END IF;
  -- 3. every competition involved (the recipient's order's hold no slot, P3-R15, but take the one
  --    lock pattern), by category_id.
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_cats FROM (
    SELECT r.category_id UNION SELECT p_category_id
    UNION SELECT y.category_id FROM public.registrations y WHERE v_rec_order IS NOT NULL AND y.order_id = v_rec_order
  ) AS s(x) WHERE x IS NOT NULL;
  PERFORM 1 FROM public.competitions WHERE category_id = ANY (v_cats) ORDER BY category_id FOR UPDATE;
  SELECT * INTO v_comp FROM public.competitions WHERE category_id = p_category_id;
  IF NOT FOUND OR v_comp.event_id <> r.event_id THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- 4. settings, 5. the team.
  SELECT * INTO v_rs FROM public.registration_settings WHERE event_id = r.event_id FOR SHARE;
  IF r.team_id IS NOT NULL THEN
    SELECT * INTO v_team FROM public.teams WHERE id = r.team_id FOR UPDATE;
  END IF;
  -- 6. vouchers by id: the old entry's (the new row's foreign key reads it) together with those the
  --    recipient's unpaid order would give back; then that order's variants by id; then the
  --    partner the new row's foreign key reads (m-1).
  PERFORM 1 FROM public.vouchers v
   WHERE v.id = r.voucher_id
      OR (v_rec_order IS NOT NULL AND v.id IN (SELECT y.voucher_id FROM public.registrations y
                                                WHERE y.order_id = v_rec_order AND y.status = 'pending_payment'))
   ORDER BY v.id
     FOR UPDATE;
  IF v_rec_order IS NOT NULL THEN
    PERFORM public.registration_lock_unpaid_cart(ARRAY[v_rec_order]);
  END IF;
  IF r.partner_id IS NOT NULL THEN
    PERFORM 1 FROM public.event_partners WHERE id = r.partner_id FOR KEY SHARE;
  END IF;
  -- 7. the registrations, by id.
  PERFORM 1 FROM public.registrations
   WHERE id = r.id OR (v_rec_order IS NOT NULL AND order_id = v_rec_order)
   ORDER BY id FOR UPDATE;
  SELECT * INTO r FROM public.registrations WHERE id = p_registration_id;

  -- Checks, with every lock held.
  IF p_transfer_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.transfers t
        WHERE t.id = p_transfer_id AND t.registration_id = r.id AND t.status = 'pending' AND t.expires_at > now()) THEN
    RAISE EXCEPTION 'gone';
  END IF;
  IF r.status <> 'confirmed' THEN
    RAISE EXCEPTION 'gone';
  END IF;
  IF public.registration_refund_in_flight(r.id) THEN
    RAISE EXCEPTION 'refund_pending';
  END IF;
  -- Changed here (competition change): a pending surcharge would move the entry the new holder
  -- takes; one past its window is expired instead (its order row is locked in step 1).
  PERFORM public.registration_expire_due_surcharges(r.id);
  IF EXISTS (SELECT 1 FROM public.orders x
              WHERE x.kind = 'surcharge' AND x.surcharge_registration_id = r.id AND x.status = 'pending') THEN
    RAISE EXCEPTION 'surcharge_open';
  END IF;
  -- I-1: an open invite follows the organizer's switch and date (§5.4). The settings row is held FOR
  -- SHARE, so a save of the payments section waits for this accept or this accept sees it.
  IF p_kind = 'runner'
     AND (NOT v_rs.transfer_enabled OR v_rs.transfer_until IS NULL
          OR (now() AT TIME ZONE 'Europe/Warsaw')::date > v_rs.transfer_until) THEN
    RAISE EXCEPTION 'transfer_off';
  END IF;
  IF r.email IS NULL OR r.guardian_profile_id IS NOT NULL
     OR r.birth_date IS NULL OR r.birth_date > (v_rs.event_date - interval '18 years')::date
     OR (r.team_id IS NOT NULL AND v_team.captain_registration_id IS DISTINCT FROM r.id) THEN
    RAISE EXCEPTION 'not_transferable';
  END IF;
  IF v_email = lower(btrim(r.email)) THEN
    RAISE EXCEPTION 'same_person';
  END IF;
  IF v_birth > (v_rs.event_date - interval '18 years')::date THEN
    RAISE EXCEPTION 'recipient_minor';
  END IF;
  IF (r.team_id IS NOT NULL AND p_category_id <> r.category_id)
     OR (r.team_id IS NULL AND v_comp.kind = 'team') THEN
    RAISE EXCEPTION 'team_competition';
  END IF;
  IF p_category_id <> r.category_id AND v_comp.hidden_at IS NOT NULL THEN
    RAISE EXCEPTION 'unavailable';
  END IF;
  -- Changed here (sec M1): a move into another competition needs a free place there, held places
  -- counted (taken + held + 1 <= capacity). Without it a transfer could fill the places paid gift
  -- vouchers hold. The target row is locked (step 3).
  IF p_category_id <> r.category_id AND v_comp.taken + v_comp.held + 1 > v_comp.capacity THEN
    RAISE EXCEPTION 'full';
  END IF;
  -- Ruling 2: the target's list price in the old order's frozen tier.
  v_price := CASE WHEN o.tier_id IS NULL THEN 0 ELSE public.registration_tier_price(p_category_id, o.tier_id) END;
  IF v_price IS DISTINCT FROM r.list_price THEN
    RAISE EXCEPTION 'price_differs';
  END IF;
  IF p_kind = 'runner' THEN
    IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_profile_id AND lower(btrim(p.email)) = v_email) THEN
      RAISE EXCEPTION 'profile_mismatch';
    END IF;
    IF jsonb_typeof(p_consent) IS DISTINCT FROM 'object' OR (p_consent->'serviceRegulamin') IS DISTINCT FROM 'true'::jsonb THEN
      RAISE EXCEPTION 'consents_required';
    END IF;
    IF jsonb_typeof(coalesce(p_consent->'consentIds', '[]'::jsonb)) <> 'array'
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_consent->'consentIds', '[]'::jsonb)) AS t(e)
                   WHERE jsonb_typeof(e) <> 'string'
                      OR (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') THEN
      RAISE EXCEPTION 'consents_changed';
    END IF;
    -- Changed here: the recipient is an adult, so no minors_only consent.
    SELECT coalesce(array_agg(DISTINCT x::uuid ORDER BY x::uuid), '{}') INTO v_sent
      FROM jsonb_array_elements_text(coalesce(p_consent->'consentIds', '[]'::jsonb)) AS t(x);
    SELECT coalesce(array_agg(ec.id ORDER BY ec.id), '{}') INTO v_have
      FROM public.event_consents ec WHERE ec.event_id = r.event_id AND NOT ec.minors_only;
    IF v_sent IS DISTINCT FROM v_have THEN
      RAISE EXCEPTION 'consents_changed';
    END IF;
  END IF;

  -- The recipient's own live entry, read again under the locks.
  SELECT * INTO v_rec FROM public.registrations x
   WHERE x.event_id = r.event_id AND x.email IS NOT NULL AND lower(x.email) = v_email AND x.status = ANY (c_live)
   LIMIT 1;
  IF FOUND THEN
    IF v_rec.status = 'confirmed' THEN
      RAISE EXCEPTION 'duplicate';
    END IF;
    IF v_rec.order_id IS NULL OR v_rec.order_id IS DISTINCT FROM v_rec_order THEN
      RAISE EXCEPTION 'transfer_retry' USING ERRCODE = '40001';
    END IF;
    IF (SELECT count(*) FROM public.registrations x WHERE x.order_id = v_rec.order_id) > 1 THEN
      RAISE EXCEPTION 'pending_elsewhere';
    END IF;
    -- §2: an unpaid entry alone in its order is replaced. It held no slot (P3-R15); its voucher
    -- uses and stock go back (D7-18). Every lock it needs is held.
    PERFORM public.cancel_order(v_rec.order_id, 'transfer_accepted');
  END IF;

  -- 3. the new registration, with the old one's money.
  BEGIN
    v_ip := nullif(p_consent->>'ip', '')::inet;
  EXCEPTION WHEN others THEN
    v_ip := NULL;
  END;
  BEGIN
    v_new := public.registration_group_insert(
      v_rs,
      p_person || jsonb_build_object('categoryId', p_category_id,
                                     'role', CASE WHEN p_kind = 'runner' THEN 'self' ELSE 'adult' END,
                                     'email', v_email),
      0, coalesce(p_actor, p_profile_id), NULL, NULL, r.order_id, 'confirmed', r.price, v_ip, v_ua,
      r.list_price, r.voucher_id, r.partner_id);
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM LIKE 'duplicate:%' THEN
      RAISE EXCEPTION 'duplicate';
    END IF;
    RAISE;
  END;
  UPDATE public.registrations
     SET team_id = r.team_id, team_position = r.team_position, refunded = r.refunded
   WHERE id = v_new;
  -- Carry from task 2: the captain role moves before the old row leaves live.
  IF r.team_id IS NOT NULL THEN
    UPDATE public.teams SET captain_registration_id = v_new WHERE id = r.team_id AND captain_registration_id = r.id;
  END IF;

  -- 4. the old registration leaves live (the refunded amount goes with the line).
  UPDATE public.registrations SET status = 'transferred_out', refunded = 0
   WHERE id = r.id AND status = 'confirmed';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gone';
  END IF;
  IF r.team_leg IS NOT NULL THEN
    UPDATE public.registrations SET team_leg = r.team_leg WHERE id = v_new;
  END IF;

  -- 5. the lines follow.
  IF r.order_id IS NOT NULL THEN
    UPDATE public.order_lines SET registration_id = v_new
     WHERE order_id = r.order_id AND registration_id = r.id AND kind IN ('entry', 'extra');
    -- Changed here: a paid surcharge is part of the entry's price (registrations.price, copied
    -- above), so its line follows too. orders.surcharge_registration_id keeps naming the entry the
    -- move was paid for.
    UPDATE public.order_lines SET registration_id = v_new
     WHERE order_id = ANY (v_orders) AND registration_id = r.id AND kind = 'surcharge';
  END IF;

  -- 6. a confirmed slot moves (its free place checked above; changed here, sec M1).
  IF p_category_id <> r.category_id THEN
    UPDATE public.competitions SET taken = taken - 1 WHERE category_id = r.category_id;
    UPDATE public.competitions SET taken = taken + 1 WHERE category_id = p_category_id;
  END IF;

  -- 7. participants (§14.3, D7-24).
  IF r.participant_id IS NOT NULL THEN
    IF v_rs.closes_at IS NOT NULL AND clock_timestamp() < v_rs.closes_at THEN
      UPDATE public.participants SET removed_at = now(), updated_at = now()
       WHERE id = r.participant_id AND removed_at IS NULL;
    ELSE
      INSERT INTO public.operator_alerts (kind, order_id, payload, dedupe_key)
      SELECT 'host_withdraw', r.order_id,
             jsonb_build_object('reason', 'transfer', 'registrationId', r.id, 'eventId', r.event_id,
                                'bib', p.bib_number),
             'host_withdraw:transfer:' || r.id
        FROM public.participants p WHERE p.id = r.participant_id
      ON CONFLICT ON CONSTRAINT operator_alerts_dedupe_key_key DO NOTHING;
      v_host := true;
    END IF;
  END IF;
  v_part := public.insert_registration_participant(v_new);

  RETURN jsonb_build_object(
    'registrationId', v_new, 'oldRegistrationId', r.id, 'participantId', v_part, 'hostWithdraw', v_host,
    'senderProfileId', r.profile_id, 'senderEmail', r.email, 'eventId', r.event_id, 'orderId', r.order_id);
END $$;
REVOKE EXECUTE ON FUNCTION public.apply_transfer(uuid, jsonb, uuid, uuid, jsonb, text, uuid, uuid)
  FROM public, anon, authenticated, service_role;
