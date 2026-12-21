-- Gift voucher („Voucher w prezencie”), task 6: expiry and reminders, run by the registration-jobs
-- step `gift_vouchers` (supabase/functions/_shared/registration/jobsRun.js).
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md („Expiry”, „Reminders”).
--
--   * expire_gift_vouchers: an unused gift voucher past valid_until gives its held place back
--     (competitions.held − 1), is disabled and stamped expired_at. Nothing is refunded (the buyer
--     accepted the forfeit term). A voucher whose one use is taken by a redemption order awaiting
--     payment (used > 0, redeemed_at null) is left alone until that order resolves: confirmed, it is
--     redeemed; expired or cancelled, its use is given back and the next run expires it.
--   * claim_gift_voucher_reminders: the 7- and 2-day reminders to the buyer, each claimed at most
--     once (reminder_7_sent_at / reminder_2_sent_at), never for an erased buyer address, never
--     when the reminder's moment precedes the purchase, the 7-day one never late (within 2 days).
--
-- New functions only; nothing recreated. Supabase-only tables: no Drizzle migration.
--
-- Lock order (pricing-vouchers-transfers.md): competitions before vouchers, as
-- registration_redeem_gift_holds. The claim locks only vouchers rows, SKIP LOCKED (never waits).

-- ---------------------------------------------------------------- expire_gift_vouchers

-- → how many vouchers expired. The candidates are a plain read; each is then locked (its competition
-- FOR UPDATE, then the voucher FOR UPDATE) and re-checked, so a redemption that won the race (used 1,
-- or holds_slot false and redeemed_at set) is skipped. Ordered by competition then id: the locks this
-- transaction accumulates follow the global order.
CREATE FUNCTION public.expire_gift_vouchers(p_now timestamptz DEFAULT now()) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  c record;
  v record;
  n integer := 0;
BEGIN
  FOR c IN
    SELECT x.id, vc.category_id
      FROM public.vouchers x
      JOIN public.voucher_competitions vc ON vc.voucher_id = x.id
     WHERE x.gift_order_id IS NOT NULL AND x.holds_slot AND x.used = 0 AND x.valid_until <= p_now
     ORDER BY vc.category_id, x.id
  LOOP
    PERFORM 1 FROM public.competitions WHERE category_id = c.category_id FOR UPDATE;
    SELECT x.holds_slot, x.used, x.valid_until INTO v FROM public.vouchers x WHERE x.id = c.id FOR UPDATE;
    CONTINUE WHEN NOT (v.holds_slot AND v.used = 0 AND v.valid_until <= p_now);
    UPDATE public.vouchers
       SET holds_slot = false, expired_at = p_now, disabled_at = coalesce(disabled_at, p_now)
     WHERE id = c.id;
    UPDATE public.competitions SET held = held - 1 WHERE category_id = c.category_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION public.expire_gift_vouchers(timestamptz) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_gift_vouchers(timestamptz) TO service_role;

-- ---------------------------------------------------------------- claim_gift_voucher_reminders

-- The vouchers whose p_days-day reminder is due, claimed (stamped) before the e-mail goes out:
-- at-most-once, a failed send is alerted and never resent. Due: still holding its place, unused (no
-- redemption awaiting payment), not disabled; the buyer address not erased; the stamp NULL;
-- valid_until − p_days days <= now() < valid_until; that moment at or after the payment (a voucher
-- shorter than p_days days, or bought late, never gets that reminder); the 7-day one only while more
-- than 2 days are left (never late, never together with the 2-day one).
CREATE FUNCTION public.claim_gift_voucher_reminders(p_days integer, p_limit integer DEFAULT 100) RETURNS SETOF uuid
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  IF p_days IS NULL OR p_days NOT IN (7, 2) THEN
    RAISE EXCEPTION 'invalid_days';
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT x.id FROM public.vouchers x
      JOIN public.orders o ON o.id = x.gift_order_id
     WHERE x.holds_slot AND x.used = 0 AND x.disabled_at IS NULL
       AND o.buyer_email IS NOT NULL
       AND (CASE WHEN p_days = 7 THEN x.reminder_7_sent_at ELSE x.reminder_2_sent_at END) IS NULL
       AND x.valid_until - make_interval(days => p_days) <= now() AND now() < x.valid_until
       AND x.valid_until - make_interval(days => p_days) >= o.paid_at
       AND (p_days <> 7 OR x.valid_until - now() > interval '2 days')
     ORDER BY x.valid_until, x.id
     LIMIT greatest(p_limit, 0)
       FOR UPDATE OF x SKIP LOCKED
  )
  UPDATE public.vouchers x
     SET reminder_7_sent_at = CASE WHEN p_days = 7 THEN now() ELSE x.reminder_7_sent_at END,
         reminder_2_sent_at = CASE WHEN p_days = 2 THEN now() ELSE x.reminder_2_sent_at END
    FROM due
   WHERE x.id = due.id
     AND (CASE WHEN p_days = 7 THEN x.reminder_7_sent_at ELSE x.reminder_2_sent_at END) IS NULL
  RETURNING x.id;
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_gift_voucher_reminders(integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_gift_voucher_reminders(integer, integer) TO service_role;
