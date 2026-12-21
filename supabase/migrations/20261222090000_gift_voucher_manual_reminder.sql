-- Gift voucher: the organizer's own reminder to the buyer („Wyślij przypomnienie” in „Sprzedane
-- vouchery”, organizer-vouchers action `remind_gift`).
--
--   * vouchers.manual_reminder_sent_at: when the organizer's last reminder was claimed. A timestamp
--     only, no personal data (export-my-data and delete-my-account need nothing). Writable under
--     vouchers_gift_guard, which guards only the voucher's paid terms.
--   * claim_gift_voucher_manual_reminder(voucher, event): the throttle and the claim in one
--     transaction. The voucher row is locked (FOR UPDATE; the `vouchers` step of the one lock order,
--     nothing earlier is locked, nothing later is taken), its state checked, and the stamp written,
--     so two clicks at once claim one reminder. Refusals:
--       not_found          no gift voucher with this id in this event
--       voucher_inactive   not „aktywny”: redeemed, a use held by an entry awaiting payment, expired,
--                          past valid_until, disabled, no longer holding its place, fully refunded or
--                          reserved, or a refund of its line still pending / unknown at dpay
--       buyer_erased       the buyer's address is gone (delete-my-account, the purge)
--       reminder_throttled a manual reminder was claimed less than 24 h ago
--     The automatic 7- and 2-day reminders (reminder_7_sent_at / reminder_2_sent_at) do not count.
--   Service role only (explicit REVOKE from anon, authenticated).
-- Supabase-only table: no Drizzle migration.

ALTER TABLE public.vouchers ADD COLUMN manual_reminder_sent_at timestamptz;

CREATE FUNCTION public.claim_gift_voucher_manual_reminder(p_voucher_id uuid, p_event_id uuid) RETURNS timestamptz
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  v public.vouchers%ROWTYPE;
  v_email text;
  v_line public.order_lines%ROWTYPE;
  v_now timestamptz := now();
BEGIN
  SELECT * INTO v FROM public.vouchers
   WHERE id = p_voucher_id AND event_id = p_event_id AND gift_order_id IS NOT NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT o.buyer_email INTO v_email FROM public.orders o WHERE o.id = v.gift_order_id;
  SELECT * INTO v_line FROM public.order_lines l WHERE l.order_id = v.gift_order_id AND l.kind = 'voucher';
  IF NOT v.holds_slot OR v.used <> 0 OR v.redeemed_at IS NOT NULL OR v.expired_at IS NOT NULL
     OR v.disabled_at IS NOT NULL OR v_now >= v.valid_until
     OR v_line.id IS NULL OR v_line.refunded >= v_line.amount
     OR EXISTS (SELECT 1 FROM public.refunds r WHERE r.order_line_id = v_line.id AND r.dpay_status IN ('pending', 'unknown')) THEN
    RAISE EXCEPTION 'voucher_inactive';
  END IF;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'buyer_erased';
  END IF;
  IF v.manual_reminder_sent_at IS NOT NULL AND v.manual_reminder_sent_at > v_now - interval '24 hours' THEN
    RAISE EXCEPTION 'reminder_throttled';
  END IF;
  UPDATE public.vouchers SET manual_reminder_sent_at = v_now WHERE id = v.id;
  RETURN v_now;
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_gift_voucher_manual_reminder(uuid, uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_gift_voucher_manual_reminder(uuid, uuid) TO service_role;
