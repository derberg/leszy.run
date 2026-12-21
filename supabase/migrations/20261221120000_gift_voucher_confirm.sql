-- Gift voucher („Voucher w prezencie”), task 3: the payment issues the voucher.
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md („Buying”, „Slot hold”, „Code format”).
--
--   * registration_gift_code: a code for an event, PRE-XXXX-XXXX (three consonants of the slug, then
--     8 symbols of CODE_ALPHABET, 40 random bits).
--   * registration_confirm_voucher: confirm_order's voucher branch. The place is held
--     (competitions.held + 1) and the vouchers row (100 %, one use, holds_slot) with its one
--     competition link is written; or, when the competition is full, hidden or no longer sold, or the
--     payment came later than 7 days (+ the 5-minute grace) before the close, the payment is refunded
--     in full (late_refund) and nothing is issued. gift_vouchers_enabled is not checked again:
--     switching sales off never refunds a payment already made.
--   * claim_voucher_confirmations: a lost „Twój voucher na …” for the registration-jobs resend
--     (claim_surcharge_confirmations' rule), never for an erased buyer address.
--   * email_delivery_events.kind: the three gift voucher e-mails.
--
-- Recreated from its latest body on main, changed only where marked `Changed here (gift voucher)`:
--   confirm_order  from 20261124120000_competition_change_settle.sql
-- CREATE OR REPLACE keeps its grants. Supabase-only tables: no Drizzle migration.
--
-- Lock order (pricing-vouchers-transfers.md) in the voucher branch: the order (confirm_order's
-- FOR UPDATE) → the payment attempt (confirm_order's UPDATE) → the competition (FOR UPDATE) → the
-- settings (FOR SHARE) → the new vouchers row and its link.

-- ---------------------------------------------------------------- registration_gift_code

-- Internal. The prefix is the first three characters of upper(slug) that are consonants of
-- CODE_ALPHABET (vouchers.js), padded with X: 'niebokros' → NBK. The random part is 8 symbols of
-- CODE_ALPHABET, each one byte & 31 (32 symbols, so unbiased): 40 bits. Unique per event is not
-- promised here: registration_confirm_voucher retries on vouchers_event_code_key.
CREATE FUNCTION public.registration_gift_code(p_event_id uuid) RETURNS text
  LANGUAGE plpgsql
  VOLATILE
  SET search_path = ''
AS $$
DECLARE
  c_alphabet   constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  c_consonants constant text := 'BCDFGHJKLMNPQRSTVWXZ';
  v_slug   text;
  v_prefix text := '';
  v_bytes  bytea;
  v_random text := '';
  v_ch     text;
BEGIN
  SELECT upper(rs.slug) INTO v_slug FROM public.registration_settings rs WHERE rs.event_id = p_event_id;
  FOR i IN 1 .. coalesce(char_length(v_slug), 0) LOOP
    EXIT WHEN char_length(v_prefix) = 3;
    v_ch := substr(v_slug, i, 1);
    IF strpos(c_consonants, v_ch) > 0 THEN
      v_prefix := v_prefix || v_ch;
    END IF;
  END LOOP;
  v_prefix := rpad(v_prefix, 3, 'X');
  v_bytes := extensions.gen_random_bytes(8);
  FOR i IN 0 .. 7 LOOP
    v_random := v_random || substr(c_alphabet, (get_byte(v_bytes, i) & 31) + 1, 1);
  END LOOP;
  RETURN v_prefix || '-' || substr(v_random, 1, 4) || '-' || substr(v_random, 5, 4);
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_gift_code(uuid) FROM public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- registration_confirm_voucher

-- Internal, confirm_order's voucher branch. The caller holds the order and has flipped the attempt to
-- paid; the order is pending or expired (a paid or cancelled one never gets here).
CREATE FUNCTION public.registration_confirm_voucher(p_order_id uuid, p_attempt_id uuid, p_txn text,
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
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  SELECT * INTO c FROM public.competitions WHERE category_id = o.gift_category_id FOR UPDATE;
  SELECT * INTO rs FROM public.registration_settings WHERE event_id = o.event_id FOR SHARE;

  -- Every voucher is valid at least a week (owner decision 2026-12-20): buying stops 7 days before
  -- the close, and a payment is accepted up to 5 minutes after that (confirm_order's D3-7 grace).
  v_reason := CASE
    WHEN c.hidden_at IS NOT NULL OR c.kind <> 'individual' OR c.is_kids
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

-- ---------------------------------------------------------------- confirm_order (from 20261124120000)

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

-- ---------------------------------------------------------------- claim_voucher_confirmations

-- A lost „Twój voucher na …”: claim_surcharge_confirmations' rule for a paid voucher order, 10 minutes
-- after payment. An order whose buyer address was erased (delete-my-account) is never claimed.
CREATE FUNCTION public.claim_voucher_confirmations(p_limit integer DEFAULT 50) RETURNS SETOF uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT o.id FROM public.orders o
     WHERE o.status = 'paid' AND o.kind = 'voucher' AND o.confirmation_sent_at IS NULL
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
REVOKE EXECUTE ON FUNCTION public.claim_voucher_confirmations(integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_voucher_confirmations(integer) TO service_role;

-- ---------------------------------------------------------------- email_delivery_events.kind

-- emailTags.js KINDS gains voucher_confirmation, voucher_reminder and voucher_refunded
-- (tests/registration/unit/emailDeliveryKinds.test.js reads this list).
ALTER TABLE public.email_delivery_events DROP CONSTRAINT email_delivery_events_kind_check;
ALTER TABLE public.email_delivery_events ADD CONSTRAINT email_delivery_events_kind_check CHECK (kind IN (
  'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
  'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
  'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
  'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
  'team_swap', 'organizer_message', 'change_notice',
  'voucher_confirmation', 'voucher_reminder', 'voucher_refunded'
));
