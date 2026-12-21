-- Gift voucher („Voucher w prezencie”), task 12: the buyer changes the occasion, the dedication and
-- „Od kogo” on the order page after the purchase, while the voucher is unused.
-- Spec: docs/superpowers/specs/2026-12-20-gift-voucher-design.md.
--
--   * update_voucher_gift: locks the voucher order (FOR UPDATE; kind 'voucher' and bought by
--     p_profile_id, else not_found), then its voucher (FOR SHARE; none yet → not_found). A voucher
--     taken by an entry (used > 0, a pending redemption included), redeemed, expired, or disabled (a
--     refund reserved or accepted) → voucher_used. The texts follow validateGift (giftVouchers.js) /
--     create_voucher_order's twin: occasion one of four, dedication ≤ 120, „Od kogo” ≤ 40 code points,
--     trimmed, empty → NULL, no control characters → invalid_gift.
--
-- The timestamp is later than 20261221200000 (task 11's fix), the brief's 190000 being taken.
-- New function only: nothing is recreated. Supabase-only tables: no Drizzle migration.

CREATE FUNCTION public.update_voucher_gift(p_order_id uuid, p_profile_id uuid, p_gift jsonb)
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
  IF v.used > 0 OR v.redeemed_at IS NOT NULL OR v.expired_at IS NOT NULL OR v.disabled_at IS NOT NULL THEN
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
