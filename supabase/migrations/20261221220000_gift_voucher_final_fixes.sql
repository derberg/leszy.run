-- Gift voucher, final review fixes.
--
-- Recreated (body from the newest definition, every change marked „Changed here (gift voucher final review)”):
--   * registration_check_locks (from 20261221160000_gift_voucher_locks.sql): the close cannot move before
--     the gift_valid_until of an unpaid, unexpired voucher order either (review #2). The buyer ticked
--     that date and the forfeit evidence stores it; without this, shortening the close while the order
--     waited for payment issued a voucher shorter than the date ticked (registration_confirm_voucher
--     caps valid_until at closes_at).
--   * finish_organizer_refund (from 20261221170000_gift_voucher_refunds.sql): a refused refund re-enabled
--     the code whenever the line had been wholly reserved, even while another reservation (the one
--     covering the rest) was still pending (review #4). The code is now enabled again only once no
--     refund of the voucher line is pending or unknown and the line is not wholly given back.
-- CREATE OR REPLACE keeps the grants; the REVOKE line of registration_check_locks is repeated.
-- Lock order unchanged: orders → payment_attempts → order_lines → competitions → vouchers
-- (registration_check_locks takes no lock; its callers' locks are as before).
-- Supabase-only tables: no Drizzle migration.

CREATE OR REPLACE FUNCTION public.registration_check_locks(p_event_id uuid, p_section text, p_value jsonb) RETURNS void
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  v_rs   public.registration_settings%ROWTYPE;
  v_item jsonb;
  v_comp public.competitions%ROWTYPE;
  v_mode text;
  v_old  integer;
  v_today    date := (now() AT TIME ZONE 'Europe/Warsaw')::date;
  v_cur      uuid;
  v_cur_ends date;
  v_tiered   boolean;
  v_until    timestamptz; -- Changed here (gift voucher)
BEGIN
  SELECT * INTO v_rs FROM public.registration_settings WHERE event_id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF p_section = 'basics' AND p_value ? 'slug' AND p_value->>'slug' IS DISTINCT FROM v_rs.slug THEN
    RAISE EXCEPTION 'immutable';
  END IF;
  IF p_section = 'timing' AND p_value ? 'timing_mode' AND p_value->>'timing_mode' IS DISTINCT FROM v_rs.timing_mode THEN
    RAISE EXCEPTION 'immutable';
  END IF;
  -- Changed here (gift voucher): an active gift voucher's valid_until never moves, so the
  -- registration cannot close before the latest one (owner decision 2026-12-20).
  IF p_section = 'basics' AND p_value ? 'closes_at' AND p_value->>'closes_at' IS NOT NULL THEN
    -- Changed here (gift voucher final review): an unpaid voucher order (pending, not lapsed) has
    -- no vouchers row yet, but its buyer already ticked the date it stores (gift_valid_until), and
    -- the payment issues the voucher with that date unless the close is earlier: it counts too.
    SELECT max(u) INTO v_until FROM (
      SELECT v.valid_until AS u FROM public.vouchers v
       WHERE v.event_id = p_event_id AND v.gift_order_id IS NOT NULL AND v.holds_slot
      UNION ALL
      SELECT o.gift_valid_until FROM public.orders o
       WHERE o.event_id = p_event_id AND o.kind = 'voucher' AND o.status = 'pending' AND o.expires_at > now()
    ) w;
    IF v_until IS NOT NULL AND (p_value->>'closes_at')::timestamptz < v_until THEN
      RAISE EXCEPTION 'voucher_window_locked'
        USING DETAIL = to_char(v_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    END IF;
  END IF;
  -- A custom consent somebody accepted stays, word for word (P2-R30). Changed here: and
  -- keeps whom it applies to (minors_only).
  IF p_section = 'form' AND p_value ? 'consents' THEN
    IF EXISTS (
      SELECT 1 FROM public.event_consents ec
       WHERE ec.event_id = p_event_id AND ec.kind = 'custom'
         AND EXISTS (SELECT 1 FROM public.consent_acceptances ca WHERE ca.consent_id = ec.id)
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'consents') AS k
                          WHERE k->>'id' = ec.id::text AND k->>'text' = ec.text
                            AND coalesce((k->>'minorsOnly')::boolean, false) = ec.minors_only)) THEN
      RAISE EXCEPTION 'consent_locked';
    END IF;
  END IF;
  -- A pending team has frozen its size and its legs (ruling 5, D5-16).
  IF p_section = 'form' AND p_value ? 'leg_order' THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_object_keys(p_value->'leg_order') AS k
       WHERE NOT EXISTS (SELECT 1 FROM public.competitions c
                          WHERE c.category_id = k::uuid AND c.event_id = p_event_id)) THEN
      RAISE EXCEPTION 'foreign_id';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_each(p_value->'leg_order') AS e
        JOIN public.competitions c ON c.category_id = e.key::uuid
       WHERE (e.value)::text::boolean IS DISTINCT FROM c.leg_order_enabled
         AND public.registration_competition_in_use(c.category_id)) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
  END IF;
  -- Ruling 10: an extra with a sold variant keeps its price and stays; a sold variant stays, its
  -- stock at least what sold. publish_registration_changes calls this again with the variants
  -- locked, and apply_registration_section's writing statements check it a third time.
  IF p_section = 'extras' THEN
    -- Staged ids are this event's (apply checks them again, with the images).
    IF EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x
          WHERE x->>'id' IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.extras e WHERE e.id = (x->>'id')::uuid AND e.event_id = p_event_id))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements(x->'variants') AS v
          WHERE v->>'id' IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.extra_variants ev
                             WHERE ev.id = (v->>'id')::uuid AND ev.extra_id::text IS NOT DISTINCT FROM x->>'id'))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements_text(x->'category_ids') AS c
          WHERE NOT EXISTS (SELECT 1 FROM public.competitions k WHERE k.category_id = c::uuid AND k.event_id = p_event_id)) THEN
      RAISE EXCEPTION 'foreign_id';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.extras e
       WHERE e.event_id = p_event_id
         AND EXISTS (SELECT 1 FROM public.extra_variants ev WHERE ev.extra_id = e.id AND ev.sold > 0)
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x
                          WHERE x->>'id' = e.id::text AND (x->>'price')::integer = e.price)) THEN
      RAISE EXCEPTION 'extra_locked';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.extra_variants ev JOIN public.extras e ON e.id = ev.extra_id
       WHERE e.event_id = p_event_id AND ev.sold > 0
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements(x->'variants') AS v
                          WHERE x->>'id' = e.id::text AND v->>'id' = ev.id::text
                            AND (v->>'stock')::integer >= ev.sold)) THEN
      RAISE EXCEPTION 'extra_locked';
    END IF;
    RETURN;
  END IF;
  IF p_section <> 'competitions' THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_value->'items') AS i
     WHERE i->>'category_id' IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.competitions c
                        WHERE c.category_id = (i->>'category_id')::uuid AND c.event_id = p_event_id)) THEN
    RAISE EXCEPTION 'foreign_id';
  END IF;
  -- After publish a competition is hidden, never deleted.
  IF EXISTS (
    SELECT 1 FROM public.competitions c
     WHERE c.event_id = p_event_id
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS i
                        WHERE (i->>'category_id')::uuid = c.category_id)) THEN
    RAISE EXCEPTION 'competition_locked';
  END IF;

  v_mode := coalesce(p_value->>'pricing_mode', v_rs.pricing_mode);
  IF v_mode IS DISTINCT FROM v_rs.pricing_mode
     AND EXISTS (SELECT 1 FROM public.competitions c
                 WHERE c.event_id = p_event_id AND public.registration_competition_in_use(c.category_id)) THEN
    RAISE EXCEPTION 'price_locked';
  END IF;

  -- Ruling 9, tiered staying tiered, against the Warsaw day of this call (at staging, and again
  -- at „Opublikuj zmiany”, D7-2). Once any competition is in use, the past tiers and the current
  -- one keep their dates and stay; a future tier, new or moved, ends after the current one.
  v_tiered := v_mode = 'tiered' AND v_rs.pricing_mode = 'tiered';
  IF v_tiered THEN
    SELECT t.o_id, t.o_ends_on INTO v_cur, v_cur_ends FROM public.registration_current_tier(p_event_id) t;
    IF EXISTS (SELECT 1 FROM public.competitions c
                WHERE c.event_id = p_event_id AND public.registration_competition_in_use(c.category_id)) THEN
      IF EXISTS (
        SELECT 1 FROM public.price_tiers t
         WHERE t.event_id = p_event_id AND (t.id = v_cur OR t.ends_on < v_today)
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'tiers') AS s
                            WHERE s->>'id' = t.id::text AND (s->>'ends_on')::date IS NOT DISTINCT FROM t.ends_on)) THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_value->'tiers') AS s
         WHERE s->>'ends_on' IS NOT NULL
           AND (v_cur_ends IS NULL OR (s->>'ends_on')::date <= v_cur_ends)
           AND NOT EXISTS (SELECT 1 FROM public.price_tiers t
                            WHERE t.event_id = p_event_id AND t.id::text = s->>'id'
                              AND (t.id = v_cur OR t.ends_on < v_today))) THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
    END IF;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_value->'items') LOOP
    CONTINUE WHEN v_item->>'category_id' IS NULL;
    SELECT * INTO v_comp FROM public.competitions WHERE category_id = (v_item->>'category_id')::uuid;
    CONTINUE WHEN NOT public.registration_competition_in_use(v_comp.category_id);
    IF v_item ? 'kind' AND v_item->>'kind' IS DISTINCT FROM v_comp.kind THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF v_item ? 'hidden' AND (v_item->>'hidden')::boolean IS DISTINCT FROM (v_comp.hidden_at IS NOT NULL) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF (v_item ? 'team_min' AND (v_item->>'team_min')::integer IS DISTINCT FROM v_comp.team_min)
       OR (v_item ? 'team_max' AND (v_item->>'team_max')::integer IS DISTINCT FROM v_comp.team_max) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF v_mode = 'fixed' THEN
      SELECT p.amount INTO v_old
        FROM public.competition_prices p JOIN public.price_tiers t ON t.id = p.tier_id
       WHERE p.category_id = v_comp.category_id AND t.ends_on IS NULL
       ORDER BY t.sort_order LIMIT 1;
      IF (v_item->>'price')::integer IS DISTINCT FROM v_old THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
    END IF;
    -- Ruling 9: a competition in use keeps the amounts of its past tiers and of the current one.
    IF v_tiered AND EXISTS (
      SELECT 1 FROM public.competition_prices p JOIN public.price_tiers t ON t.id = p.tier_id
       WHERE p.category_id = v_comp.category_id AND (t.id = v_cur OR t.ends_on < v_today)
         AND (v_item->'prices'->>(t.id::text))::integer IS DISTINCT FROM p.amount) THEN
      RAISE EXCEPTION 'price_locked';
    END IF;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_check_locks(uuid, text, jsonb) FROM public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.finish_organizer_refund(p_refund_id uuid, p_outcome text) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  f        public.refunds%ROWTYPE;
  a        public.payment_attempts%ROWTYPE;
  l        public.order_lines%ROWTYPE;
  v_status text;
  v_out    jsonb;
  v_cancel jsonb := '[]'::jsonb;
  v_host   boolean := false;
  v_state  text;
  v_err    text;
  -- Changed here (gift voucher): the voucher of a voucher line, the entry it was redeemed for, and
  -- the entry whose money this refund settles (a voucher line's redeemed entry, else the line's own).
  v_gift   public.vouchers%ROWTYPE;
  v_reg    uuid;
  v_entry  uuid;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('pending', 'accepted', 'rejected', 'insufficient_balance', 'unknown') THEN
    RAISE EXCEPTION 'invalid_outcome';
  END IF;
  SELECT * INTO f FROM public.refunds WHERE id = p_refund_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF f.kind <> 'organizer' OR f.order_line_id IS NULL THEN
    RAISE EXCEPTION 'not_organizer';
  END IF;

  -- Changed here: a plain read of the line, then the refund's order with the entry's own order and
  -- its pending surcharges, by id: an accepted refund may cancel the entry, and cancel_registration
  -- locks those (and cancels the surcharges). A transfer that moved the line between the read and the
  -- lock is followed once more (a rare out-of-order lock, held briefly).
  SELECT * INTO l FROM public.order_lines WHERE id = f.order_line_id;
  -- Changed here (gift voucher): a voucher line's entry is the live one its voucher was redeemed for
  -- (a plain read): its own order is locked with the voucher order, as for an entry's line.
  IF l.kind = 'voucher' THEN
    SELECT x.id INTO v_reg FROM public.registrations x JOIN public.vouchers y ON y.id = x.voucher_id
     WHERE y.gift_order_id = f.order_id AND y.redeemed_at IS NOT NULL AND x.status = 'confirmed'
     ORDER BY x.created_at DESC LIMIT 1;
  END IF;
  PERFORM public.registration_lock_entry_orders(coalesce(l.registration_id, v_reg), f.order_id);
  SELECT * INTO a FROM public.payment_attempts WHERE id = f.payment_attempt_id FOR UPDATE;
  SELECT * INTO l FROM public.order_lines WHERE id = f.order_line_id FOR UPDATE;
  IF l.registration_id IS NOT NULL THEN
    PERFORM public.registration_lock_entry_orders(l.registration_id, NULL);
  END IF;
  -- Changed here (gift voucher): read again under the locks (a transfer moves the entry to a new
  -- registration of the same order, which is already locked; its pending surcharges are locked here).
  IF l.kind = 'voucher' THEN
    v_reg := NULL;
    SELECT x.id INTO v_reg FROM public.registrations x JOIN public.vouchers y ON y.id = x.voucher_id
     WHERE y.gift_order_id = f.order_id AND y.redeemed_at IS NOT NULL AND x.status = 'confirmed'
     ORDER BY x.created_at DESC LIMIT 1;
    IF v_reg IS NOT NULL THEN
      PERFORM public.registration_lock_entry_orders(v_reg, NULL);
    END IF;
  END IF;
  v_entry := CASE WHEN l.kind = 'voucher' THEN v_reg
                  WHEN l.kind IN ('entry', 'surcharge') THEN l.registration_id END;

  UPDATE public.refunds
     SET dpay_status = p_outcome, responded_at = now(), next_retry_at = NULL
   WHERE id = p_refund_id AND dpay_status IN ('pending', 'unknown')
  RETURNING * INTO f;
  IF NOT FOUND THEN
    SELECT dpay_status INTO v_status FROM public.refunds WHERE id = p_refund_id;
    RETURN jsonb_build_object('status', v_status, 'settled', 'already_settled',
                              'cancelled', '[]'::jsonb, 'hostWithdraw', false);
  END IF;

  IF p_outcome IN ('rejected', 'insufficient_balance') THEN
    UPDATE public.order_lines SET refunded = refunded - f.amount WHERE id = l.id;
    -- Changed here: reserve_organizer_refund adds a surcharge line's reservation to the entry too.
    IF l.kind IN ('entry', 'surcharge') THEN
      UPDATE public.registrations SET refunded = refunded - f.amount WHERE id = l.registration_id;
    END IF;
  ELSIF p_outcome = 'accepted' THEN
    UPDATE public.payment_attempts SET status = 'refunded'
     WHERE id = a.id
       AND (SELECT coalesce(sum(x.amount), 0) FROM public.refunds x
             WHERE x.payment_attempt_id = a.id AND x.dpay_status = 'accepted') >= a.grosze;
    -- Changed here: money that left for ALL of the entry ends it (registrations.price is everything
    -- paid for it, its entry line and any paid surcharge; refunded everything given back), once no
    -- other refund of its entry or surcharge lines is still in flight: a reservation alone never does
    -- (an extra line's refund never counts: its money is in neither price nor refunded). A refund of the price
    -- difference of a competition change never ends the entry: it moved and stays.
    -- Changed here (gift voucher): the entry is v_entry (a voucher line's redeemed entry, else the
    -- line's own), and its money includes the gift voucher's: it ends only once the voucher line is
    -- settled too (registration_gift_line_settled), so neither the voucher's refund to the buyer nor
    -- the surcharge's to its payer ends it alone.
    IF v_entry IS NOT NULL
       AND f.reason IS DISTINCT FROM 'competition_change'
       AND EXISTS (SELECT 1 FROM public.registrations x
                    WHERE x.id = v_entry AND x.status = 'confirmed' AND x.refunded >= x.price)
       AND NOT EXISTS (SELECT 1 FROM public.refunds x JOIN public.order_lines ol ON ol.id = x.order_line_id
                        WHERE ol.registration_id = v_entry AND ol.kind IN ('entry', 'surcharge')
                          AND x.dpay_status IN ('pending', 'unknown'))
       AND public.registration_gift_line_settled(v_entry) THEN
      -- Review fix 2: dpay has moved the money, so the acceptance is stored whatever happens to the
      -- cancellation. A cancel that fails rolls back alone (a subtransaction), is alerted and leaves
      -- the entry for the operator.
      BEGIN
        v_out := public.cancel_registration(v_entry, 'refund', f.requested_by);
        v_cancel := v_out->'cancelled';
        v_host := (v_out->>'hostWithdraw')::boolean;
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_err = MESSAGE_TEXT;
        INSERT INTO public.operator_alerts (kind, order_id, payload, dedupe_key)
        VALUES ('refund_cancel_failed', f.order_id, jsonb_build_object(
          'refundId', f.id, 'registrationId', v_entry, 'error', left(v_err, 200), 'sqlstate', v_state),
          'refund_cancel_failed:' || f.id)
        ON CONFLICT ON CONSTRAINT operator_alerts_dedupe_key_key DO NOTHING;
      END;
    END IF;
    -- Changed here (gift voucher): the last of an unused voucher's line went back: its held place is
    -- released, once (holds_slot re-checked under the voucher lock; the expiry job may have released
    -- it already), competitions before vouchers. The code stays disabled (reserve_organizer_refund).
    IF l.kind = 'voucher' AND v_reg IS NULL
       AND (SELECT coalesce(sum(x.amount), 0) FROM public.refunds x
             WHERE x.order_line_id = l.id AND x.dpay_status = 'accepted') >= l.amount
       AND NOT EXISTS (SELECT 1 FROM public.refunds x
                        WHERE x.order_line_id = l.id AND x.dpay_status IN ('pending', 'unknown')) THEN
      PERFORM 1 FROM public.competitions c
       WHERE c.category_id = (SELECT vc.category_id FROM public.voucher_competitions vc
                                JOIN public.vouchers y ON y.id = vc.voucher_id WHERE y.gift_order_id = f.order_id)
         FOR UPDATE;
      SELECT * INTO v_gift FROM public.vouchers WHERE gift_order_id = f.order_id FOR UPDATE;
      IF FOUND AND v_gift.holds_slot THEN
        UPDATE public.vouchers SET holds_slot = false, disabled_at = coalesce(disabled_at, now()) WHERE id = v_gift.id;
        UPDATE public.competitions SET held = held - 1
         WHERE category_id = (SELECT vc.category_id FROM public.voucher_competitions vc WHERE vc.voucher_id = v_gift.id);
      END IF;
    END IF;
  END IF;

  -- Changed here (gift voucher final review; replaces the rejected branch's re-enable): the reservation
  -- that took the rest of the line disabled the code (reserve_organizer_refund). Once no refund of the
  -- line is in flight any more and the line is not wholly given back (a refusal, or an accepted partial
  -- refund after a refused rest), the code works again while the unredeemed voucher still holds its
  -- place (an expired or released one stays disabled). Another reservation still pending keeps it
  -- disabled, so a refusal of one part never re-enables a code whose rest is still reserved. The
  -- voucher is locked after the line, as the lock order says (the release above took competitions first).
  IF l.kind = 'voucher'
     AND (SELECT ol.refunded FROM public.order_lines ol WHERE ol.id = l.id) < l.amount
     AND NOT EXISTS (SELECT 1 FROM public.refunds x
                      WHERE x.order_line_id = l.id AND x.dpay_status IN ('pending', 'unknown')) THEN
    SELECT * INTO v_gift FROM public.vouchers WHERE gift_order_id = f.order_id FOR UPDATE;
    IF FOUND AND v_gift.holds_slot AND v_gift.redeemed_at IS NULL AND v_gift.disabled_at IS NOT NULL THEN
      UPDATE public.vouchers SET disabled_at = NULL WHERE id = v_gift.id;
    END IF;
  END IF;

  RETURN jsonb_build_object('status', p_outcome, 'settled', 'settled', 'cancelled', v_cancel, 'hostWithdraw', v_host);
END $$;
