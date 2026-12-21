-- Gift voucher, final fix round: the refund reason of a close moved before the accepted validity, and no
-- gift text edit once a voucher is past its validity.
--
-- registration_confirm_voucher refunded both a payment later than 7 days before the close and a late
-- payment of an expired order whose gift_valid_until the organizer's moved close now precedes (security
-- review L2, 20261221233400) with reason 'closed'. The refund e-mail's 'closed' sentence says the payment
-- came later than 7 days before the close, which is wrong for the second case. It now gets its own reason
-- 'close_moved' (giftVoucherMail.js REFUND_REASONS has its sentence). refunds.reason and
-- orders.cancelled_reason are free text (no CHECK), so no constraint changes.
--
-- update_voucher_gift (final review Minor 5) did not test valid_until: in the up to 15 minutes between
-- valid_until and the expire_gift_vouchers job the buyer could still edit the gift texts of a voucher
-- giftVoucherStatus already calls „wygasły”. It now refuses that too (voucher_used, as for an expired one).
--
-- registration_confirm_voucher recreated from its newest body (20261221233400_gift_voucher_close_refund.sql),
-- changed only where marked `Changed here (close_moved)`; update_voucher_gift recreated from its only body
-- (20261221210000_gift_voucher_text.sql), changed only where marked `Changed here (final review Minor 5)`.
-- Grants kept explicit. Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- registration_confirm_voucher (from 20261221233400)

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

-- ---------------------------------------------------------------- update_voucher_gift (from 20261221210000)

CREATE OR REPLACE FUNCTION public.update_voucher_gift(p_order_id uuid, p_profile_id uuid, p_gift jsonb)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o            public.orders%ROWTYPE;
  v            public.vouchers%ROWTYPE;
  v_occasion   text;
  v_dedication text;
  v_from       text;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.kind <> 'voucher' OR p_profile_id IS NULL OR o.buyer_profile_id IS DISTINCT FROM p_profile_id THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO v FROM public.vouchers WHERE gift_order_id = o.id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- Changed here (final review Minor 5): a voucher past its valid_until is expired (giftVoucherStatus
  -- says „wygasły”) even before expire_gift_vouchers stamps expired_at, so its texts no longer change.
  IF v.used > 0 OR v.redeemed_at IS NOT NULL OR v.expired_at IS NOT NULL OR v.disabled_at IS NOT NULL
     OR now() >= v.valid_until THEN
    RAISE EXCEPTION 'voucher_used';
  END IF;

  -- validateGift's twin, as in create_voucher_order.
  IF jsonb_typeof(p_gift) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_gift->'occasion') IS DISTINCT FROM 'string'
     OR (p_gift->>'occasion') NOT IN ('prezent', 'swieta', 'urodziny', 'walentynki') THEN
    RAISE EXCEPTION 'invalid_gift';
  END IF;
  v_occasion := p_gift->>'occasion';
  v_dedication := public.registration_gift_text(p_gift->'dedication', 120);
  v_from := public.registration_gift_text(p_gift->'from', 40);

  UPDATE public.orders
     SET gift_occasion = v_occasion, gift_dedication = v_dedication, gift_from = v_from
   WHERE id = o.id;
  RETURN jsonb_build_object('occasion', v_occasion, 'dedication', v_dedication, 'from', v_from);
END $$;
REVOKE EXECUTE ON FUNCTION public.update_voucher_gift(uuid, uuid, jsonb) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_voucher_gift(uuid, uuid, jsonb) TO service_role;
