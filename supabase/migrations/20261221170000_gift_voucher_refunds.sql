-- Gift voucher („Voucher w prezencie”), task 8: refunds of a gift voucher.
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md („Refund after redemption”, organizer
-- refund of an unused voucher order).
--
--   * The organizer refunds a voucher order's one line (order_lines.kind 'voucher') through the
--     ordinary organizer refund (reserve → dpay → finish). The money always goes back on the voucher
--     order's payment, i.e. to the buyer, never to the runner who redeemed it.
--   * Unused voucher, a reservation that covers the rest of the line: the voucher is locked and
--     disabled (disabled_at) so nobody can redeem it meanwhile; refused `voucher_in_use` while a
--     redemption order holds its use (used = 1, not redeemed). dpay rejects → the line is given back
--     and the code enabled again (while it still holds its place). dpay accepts the last of the line →
--     the hold is released (holds_slot false, held − 1) exactly once, and the code stays disabled.
--   * Redeemed voucher: once the voucher line is fully refunded the live confirmed entry holding it is
--     cancelled (cancel_registration 'refund'), as an entry refund does, unless a refund of the entry's
--     own money (a surcharge the runner paid) is still owed: the entry ends when ALL of its money went
--     back, the voucher's (to the buyer) and its surcharges (to whoever paid them). The entry/surcharge
--     branch waits for the voucher line the same way, so refunding only a gift entry's surcharge never
--     cancels it. A partial refund changes nothing but money.
--   * registration_reclaim_cart: a late payment of an expired redemption order is refused (late refund,
--     reason voucher) while the voucher's refund is reserved (disabled_at), as after an accepted one.
--
-- Recreated from their latest bodies, changed only where marked `Changed here (gift voucher)`:
--   reserve_organizer_refund   from 20261124110000_competition_change_rpc.sql
--   finish_organizer_refund    from 20261124120000_competition_change_settle.sql
--   registration_reclaim_cart  from 20261221140000_gift_voucher_redeem.sql
-- CREATE OR REPLACE keeps their grants; the REVOKE/GRANT lines are repeated as in the sources.
-- Supabase-only tables: no Drizzle migration.
--
-- email_delivery_events_kind_check gains 'voucher_entry_cancelled': the runner's notice that a voucher
-- refund cancelled their entry (refundNotice.js voucherCopies), so SendGrid's reports of it are kept.
--
-- Lock order (pricing-vouchers-transfers.md): orders → payment_attempts → order_lines → competitions →
-- vouchers → registrations. reserve takes orders → attempts → lines → vouchers; finish takes the
-- voucher order with the redeeming entry's own order (registration_lock_entry_orders, id order) →
-- attempts → lines → competitions → vouchers, and cancel_registration continues from there.

-- ---------------------------------------------------------------- email_delivery_events kinds

ALTER TABLE public.email_delivery_events DROP CONSTRAINT email_delivery_events_kind_check;
ALTER TABLE public.email_delivery_events ADD CONSTRAINT email_delivery_events_kind_check CHECK (kind IN (
  'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
  'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
  'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
  'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
  'team_swap', 'organizer_message', 'change_notice',
  'voucher_confirmation', 'voucher_reminder', 'voucher_refunded', 'voucher_entry_cancelled'
));

-- ---------------------------------------------------------------- registration_gift_line_settled

-- Internal. Whether the money a gift voucher paid for this entry is settled: true for an entry with no
-- gift voucher, else when accepted refunds cover the voucher order's line and none of it is in flight.
-- A plain read: the callers hold the entry's own order lock, which every finish of a refund of the
-- entry's money takes too, so they never decide on a stale view of each other.
CREATE FUNCTION public.registration_gift_line_settled(p_registration_id uuid) RETURNS boolean
  LANGUAGE sql
  STABLE
  SET search_path = ''
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.registrations r
      JOIN public.vouchers v ON v.id = r.voucher_id AND v.gift_order_id IS NOT NULL
      JOIN public.order_lines l ON l.order_id = v.gift_order_id AND l.kind = 'voucher'
     WHERE r.id = p_registration_id
       AND ((SELECT coalesce(sum(x.amount), 0) FROM public.refunds x
              WHERE x.order_line_id = l.id AND x.dpay_status = 'accepted') < l.amount
            OR EXISTS (SELECT 1 FROM public.refunds x
                        WHERE x.order_line_id = l.id AND x.dpay_status IN ('pending', 'unknown'))))
$$;
REVOKE EXECUTE ON FUNCTION public.registration_gift_line_settled(uuid) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- reserve_organizer_refund (from 20261124110000)

CREATE OR REPLACE FUNCTION public.reserve_organizer_refund(p_line_id uuid, p_grosze integer, p_actor uuid, p_request_key text,
                                                p_registration_id uuid DEFAULT NULL)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  f      public.refunds%ROWTYPE;
  l      public.order_lines%ROWTYPE;
  o      public.orders%ROWTYPE;
  a      public.payment_attempts%ROWTYPE;
  v_date date;
  v_left integer;
  v_id   uuid := gen_random_uuid();
  v_msg  text := left(replace(v_id::text, '-', ''), 24);
  v_gift public.vouchers%ROWTYPE; -- Changed here (gift voucher)
BEGIN
  IF p_grosze IS NULL OR p_grosze <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_request_key IS NOT NULL AND (char_length(p_request_key) NOT BETWEEN 8 AND 100) THEN
    RAISE EXCEPTION 'invalid_request_key';
  END IF;
  SELECT * INTO l FROM public.order_lines WHERE id = p_line_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  SELECT * INTO o FROM public.orders WHERE id = l.order_id FOR UPDATE;
  -- Under the order lock, so a concurrent request with the same key sees the committed row.
  IF p_request_key IS NOT NULL THEN
    SELECT * INTO f FROM public.refunds WHERE request_key = p_request_key;
    IF FOUND THEN
      IF f.order_line_id IS DISTINCT FROM p_line_id OR f.amount <> p_grosze THEN
        RAISE EXCEPTION 'request_key_mismatch';
      END IF;
      RETURN jsonb_build_object('refundId', f.id, 'messageId', f.message_id, 'replay', true, 'status', f.dpay_status,
        'requestedAt', f.requested_at, 'respondedAt', f.responded_at,
        'transactionId', (SELECT pa.dpay_transaction_id FROM public.payment_attempts pa WHERE pa.id = f.payment_attempt_id));
    END IF;
  END IF;

  IF o.status <> 'paid' OR o.paid_transaction_id IS NULL THEN
    RAISE EXCEPTION 'not_paid';
  END IF;
  SELECT rs.event_date INTO v_date FROM public.registration_settings rs WHERE rs.event_id = o.event_id;
  IF v_date IS NULL OR now() >= public.registration_refund_cutoff(v_date) THEN
    RAISE EXCEPTION 'race_day';
  END IF;
  SELECT * INTO a FROM public.payment_attempts
   WHERE order_id = o.id AND dpay_transaction_id = o.paid_transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_paid';
  END IF;
  -- dpay (2026-11-03): refunds of one transaction go one at a time (see 20261113100000).
  IF EXISTS (SELECT 1 FROM public.refunds r
              WHERE r.payment_attempt_id = a.id
                AND ((r.dpay_status = 'pending' AND r.responded_at IS NULL
                      AND coalesce(r.requested_at, r.created_at) > now() - interval '15 minutes')
                     OR (r.dpay_status = 'unknown' AND r.requested_at > now() - interval '15 minutes'))) THEN
    RAISE EXCEPTION 'refund_in_progress';
  END IF;

  -- Both caps: the line's and record_refund's per attempt.
  SELECT * INTO l FROM public.order_lines WHERE id = p_line_id FOR UPDATE;
  -- V-89: the line is read again under the order lock, which apply_transfer also holds while it
  -- moves the line to the new holder. A dialog opened on the old holder's row is refused.
  -- Changed here (gift voucher): a voucher line belongs to no registration. The dialog of a redeemed
  -- entry's row passes that entry: it must still be a live entry on this order's voucher (a transfer
  -- that moved the entry on, or a cancel, is entry_changed). Without it, the voucher's own refund.
  IF l.kind = 'voucher' THEN
    IF p_registration_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.registrations x JOIN public.vouchers y ON y.id = x.voucher_id
          WHERE x.id = p_registration_id AND y.gift_order_id = o.id
            AND x.status IN ('confirmed', 'pending_payment')) THEN
      RAISE EXCEPTION 'entry_changed';
    END IF;
  ELSIF p_registration_id IS NOT NULL AND l.registration_id IS DISTINCT FROM p_registration_id THEN
    RAISE EXCEPTION 'entry_changed';
  END IF;
  v_left := least(l.amount - l.refunded, a.grosze - public.registration_attempt_refunds_held(a.id));
  IF p_grosze > v_left THEN
    RAISE EXCEPTION 'exceeds:%', greatest(v_left, 0);
  END IF;
  -- Changed here (gift voucher): a reservation of the rest of an unused voucher's line takes the code
  -- out of use under the voucher's row lock (after the lines), so a redemption and the refund never
  -- both win: one holding the use (used = 1, not redeemed: a pending redemption order) refuses the
  -- refund until it resolves; otherwise the code is disabled (claim_registration_voucher refuses it).
  -- A redeemed voucher stays as it is: its refund cancels the entry once accepted.
  IF l.kind = 'voucher' AND p_grosze = l.amount - l.refunded THEN
    SELECT * INTO v_gift FROM public.vouchers WHERE gift_order_id = o.id FOR UPDATE;
    IF FOUND AND v_gift.redeemed_at IS NULL THEN
      IF v_gift.used > 0 THEN
        RAISE EXCEPTION 'voucher_in_use';
      END IF;
      UPDATE public.vouchers SET disabled_at = coalesce(disabled_at, now()) WHERE id = v_gift.id;
    END IF;
  END IF;
  UPDATE public.order_lines SET refunded = refunded + p_grosze
   WHERE id = p_line_id AND refunded + p_grosze <= amount;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exceeds:%', greatest(l.amount - l.refunded, 0);
  END IF;
  -- Changed here: a paid surcharge is part of the entry's price, so its refund is the entry's too.
  IF l.kind IN ('entry', 'surcharge') THEN
    UPDATE public.registrations SET refunded = refunded + p_grosze WHERE id = l.registration_id;
  END IF;

  BEGIN
    INSERT INTO public.refunds (id, order_id, payment_attempt_id, order_line_id, amount, kind, reason,
                                requested_by, message_id, request_key)
    VALUES (v_id, o.id, a.id, l.id, p_grosze, 'organizer', 'organizer', p_actor, v_msg, p_request_key);
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'request_key_mismatch';
  END;
  RETURN jsonb_build_object('refundId', v_id, 'messageId', v_msg, 'transactionId', a.dpay_transaction_id,
                            'replay', false, 'status', 'pending', 'requestedAt', NULL, 'respondedAt', NULL);
END $$;

REVOKE EXECUTE ON FUNCTION public.reserve_organizer_refund(uuid, integer, uuid, text, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_organizer_refund(uuid, integer, uuid, text, uuid) TO service_role;

-- ---------------------------------------------------------------- finish_organizer_refund (from 20261124120000)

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
    -- Changed here (gift voucher): the reservation that took the rest of the line disabled the code
    -- (reserve_organizer_refund); with the money back on the line the code works again, while the
    -- voucher still holds its place (an expired one stays disabled). The voucher is locked after the
    -- line, as the lock order says.
    IF l.kind = 'voucher' AND l.refunded = l.amount THEN
      SELECT * INTO v_gift FROM public.vouchers WHERE gift_order_id = f.order_id FOR UPDATE;
      IF FOUND AND v_gift.holds_slot THEN
        UPDATE public.vouchers SET disabled_at = NULL WHERE id = v_gift.id;
      END IF;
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

  RETURN jsonb_build_object('status', p_outcome, 'settled', 'settled', 'cancelled', v_cancel, 'hostWithdraw', v_host);
END $$;

-- ---------------------------------------------------------------- registration_reclaim_cart (from 20261221140000)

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
    -- Changed here (gift voucher, task 8): also while its refund is reserved (disabled_at): the
    -- buyer's money is on its way back, so the place is no longer the voucher's to give.
    UPDATE public.vouchers AS x SET used = x.used + u.n
     WHERE x.id = u.voucher_id AND x.used + u.n <= x.max_uses
       AND (x.gift_order_id IS NULL
            OR NOT (x.expired_at IS NOT NULL OR x.disabled_at IS NOT NULL
                    OR (NOT x.holds_slot AND x.redeemed_at IS NULL)));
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
