-- Gift voucher hardening:
--   * organizer_mark_paid_offline (from 20261124120000, its newest body) and extend_order_window (from
--     20261102102000, its newest body) refuse a gift voucher order (`voucher_order`): it is paid online
--     only, and confirming it here would mark it paid without issuing the voucher; its window is the
--     one create_voucher_order set.
--   * registration_confirm_voucher (from 20261221200000, its newest body): a payment that arrives after
--     the order's own gift_valid_until (an expired order paid very late) issues no voucher and is
--     refunded in full, as a payment after the sale's close is (late_refund, reason 'gift_expired').
-- Each body is unchanged apart from the lines marked „Changed here (hardening)”. Grants kept explicit.

-- ---------------------------------------------------------------- organizer_mark_paid_offline (from 20261124120000)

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

-- ---------------------------------------------------------------- extend_order_window (from 20261102102000)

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

-- ---------------------------------------------------------------- registration_confirm_voucher (from 20261221200000)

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
    WHEN c.taken + c.held + 1 > c.capacity THEN 'full'
  END;
  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, p_attempt_id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.competitions SET held = held + 1 WHERE category_id = c.category_id;
  -- Changed here (gift voucher, task 11 fix): the validity the order fixed (the date the buyer ticked),
  -- not recomputed at payment, so a payment after midnight does not move it; never past the close.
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
