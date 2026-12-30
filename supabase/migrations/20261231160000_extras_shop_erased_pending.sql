-- Extras shop („Sklepik”): a payment of a pending shop order whose buyer was erased goes back in full
-- (late_refund, reason 'unavailable') and its pieces go back on sale, as for an expired one. Until now it
-- became a paid order nobody could be told about.
--
-- Recreated from its latest body, changed only where marked `Changed here (erased pending order)`:
--   registration_confirm_shop   from 20261231120000_extras_shop_orders.sql
-- Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- registration_confirm_shop (from 20261231120000)

-- Internal, confirm_order's shop branch. The caller holds the order and has flipped the attempt to
-- paid; the order is pending or expired (a paid or cancelled one never gets here).
--
--   * Until expires_at + 5 minutes (confirm_order's D3-7 grace) the club's later changes do not matter:
--     the switch, „Zamówienia do”, the pickup, the event's state. A pending order still holds its stock;
--     one the expiry job got to first claims it again.
--   * Later, every product must still be sold in the shop, too.
--   * An order whose buyer was erased is never honoured, in the grace either: nobody is left to tell or to
--     collect the goods. Expired: delete-my-account or the 30-day purge. Changed here (erased pending order):
--     pending, too, when delete-my-account's cancel_order failed; registration_drop_unpaid_order then cancels
--     it and gives its stock back.
--   * Otherwise the whole payment goes back once (late_refund: unavailable, closed or stock).
CREATE OR REPLACE FUNCTION public.registration_confirm_shop(p_order_id uuid, p_attempt_id uuid, p_txn text,
                                                 p_grosze integer, p_source text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  o        public.orders%ROWTYPE;
  v_reason text;
  v_refund jsonb;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;

  -- Changed here (erased pending order): whatever the order's status.
  IF o.buyer_email IS NULL THEN
    v_reason := 'unavailable';
  ELSIF now() > o.expires_at + interval '5 minutes' THEN
    PERFORM 1 FROM public.registration_settings rs WHERE rs.event_id = o.event_id FOR SHARE;
    v_reason := CASE
      WHEN NOT EXISTS (SELECT 1 FROM public.registration_settings rs
                         JOIN public.clubs c ON c.id = rs.club_id AND c.registration_enabled
                        WHERE rs.event_id = o.event_id AND rs.state = 'published')
        OR EXISTS (SELECT 1 FROM public.order_lines l
                     JOIN public.extra_variants v ON v.id = l.extra_variant_id
                     JOIN public.extras e ON e.id = v.extra_id
                    WHERE l.order_id = o.id AND NOT e.shop_enabled) THEN 'unavailable'
      WHEN EXISTS (SELECT 1 FROM public.order_lines l
                     JOIN public.extra_variants v ON v.id = l.extra_variant_id
                     JOIN public.extras e ON e.id = v.extra_id
                    WHERE l.order_id = o.id
                      AND e.order_until < (now() AT TIME ZONE 'Europe/Warsaw')::date) THEN 'closed'
    END;
  END IF;

  IF v_reason IS NULL AND o.status = 'expired' THEN
    -- All of the cart or none: a refusal rolls back the variants already claimed.
    BEGIN
      PERFORM public.registration_reclaim_cart(o.id);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'stock' THEN
        RAISE;
      END IF;
      v_reason := 'stock';
    END;
  END IF;

  IF v_reason IS NOT NULL THEN
    PERFORM public.registration_drop_unpaid_order(o.id, o.status, v_reason);
    v_refund := public.registration_refund_attempt(o.id, p_attempt_id, p_grosze, 'late_refund', v_reason, p_source);
    RETURN jsonb_build_object('outcome', 'late_refund', 'refund', v_refund);
  END IF;

  UPDATE public.orders SET status = 'paid', paid_at = now(), paid_transaction_id = p_txn
   WHERE id = o.id AND status IN ('pending', 'expired');
  RETURN jsonb_build_object('outcome', 'shop_paid', 'orderId', o.id);
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_confirm_shop(uuid, uuid, text, integer, text)
  FROM public, anon, authenticated, service_role;
