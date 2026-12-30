-- Extras shop („Sklepik”), task 10b: „Odstąp od umowy tutaj”, the withdrawal function of Article 11a of
-- Directive 2011/83/EU (added by Directive (EU) 2023/2673). The buyer of a paid shop order files the
-- statement on the order's page; LESZY.RUN passes it on to the club, which is the seller.
--
--   * shop_withdrawals: the statements, append-only.
--   * file_shop_withdrawal: files one (withdraw-shop-order).
--   * claim_shop_withdrawal_mails: a receipt, or an e-mail to the club, that SendGrid has not accepted, for the
--     registration-jobs re-send.
--   * claim_shop_pickup_notices: a withdrawn product is not „left to collect”.
--   * the kind of the receipt in email_delivery_events.
-- Supabase-only tables: no Drizzle migration.

-- ---------------------------------------------------------------- shop_withdrawals

CREATE TABLE public.shop_withdrawals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES public.orders(id) ON DELETE RESTRICT,
  -- As they were at the statement: [{ lineId, name, variant, qty, amount }], qty and amount (grosze)
  -- being what was left of the line after refunds. A line is in one statement at most (file_shop_withdrawal).
  items           jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) BETWEEN 1 AND 20),
  -- As the buyer confirmed them; null once the account is deleted.
  name            text CHECK (char_length(name) BETWEEN 1 AND 200),
  email           text CHECK (char_length(email) BETWEEN 3 AND 254),
  -- The date of the statement: the database's, never the client's or the e-mail's.
  withdrawn_at    timestamptz NOT NULL DEFAULT now(),
  -- Of the receipt, and of the e-mail to the club: when it was last claimed for sending, when SendGrid accepted
  -- it, and when it was given up (refused for good, too old, or the address is of a deleted account). With
  -- neither of the last two it is sent again, until a day after the statement.
  receipt_claimed_at timestamptz,
  receipt_sent_at    timestamptz,
  receipt_failed_at  timestamptz,
  club_claimed_at    timestamptz,
  club_sent_at       timestamptz,
  club_failed_at     timestamptz
);
CREATE INDEX shop_withdrawals_order_idx ON public.shop_withdrawals (order_id);
CREATE INDEX shop_withdrawals_email_idx ON public.shop_withdrawals (email) WHERE email IS NOT NULL;
COMMENT ON TABLE public.shop_withdrawals IS
  'Statements of withdrawal from an extras shop purchase. Append-only: the service role reads them, stamps the e-mails and erases the name and e-mail.';
ALTER TABLE public.shop_withdrawals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_withdrawals FROM public, anon, authenticated, service_role;
GRANT SELECT, UPDATE (name, email, receipt_claimed_at, receipt_sent_at, receipt_failed_at, club_claimed_at, club_sent_at, club_failed_at)
  ON public.shop_withdrawals TO service_role;

-- ---------------------------------------------------------------- file_shop_withdrawal

-- Files the statement for the lines of a paid shop order, each as a whole, for what is left of it. Never
-- refused for time: the 14 days run from the pickup, which nobody records, so the club decides. No money
-- and no stock moves.
--
-- Everything is decided under the order's row lock (lock order: orders first; nothing after it is locked),
-- so of two requests one files the line and the other finds it filed. A line filed before, or refunded in
-- full, is left out; a request with nothing new gets the statements there are.
-- → { created: the new statement's id or null, withdrawals: [{ id, withdrawnAt, email, items, receipt }] },
--   the statements that name any of the lines, oldest first; receipt: 'sent' (accepted by SendGrid), 'failed'
--   (given up, or a day after the statement) or 'retry' (neither: registration-jobs sends it again).
-- Raises invalid_person, invalid_lines, not_found (also somebody else's order), not_shop, not_paid,
-- nothing_left.
CREATE FUNCTION public.file_shop_withdrawal(p_order_id uuid, p_profile_id uuid, p_line_ids uuid[], p_name text, p_email text)
  RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
DECLARE
  o       public.orders%ROWTYPE;
  v_items jsonb;
  v_id    uuid;
  v_filed jsonb;
BEGIN
  IF coalesce(btrim(p_name), '') = '' OR coalesce(btrim(p_email), '') = '' THEN
    RAISE EXCEPTION 'invalid_person';
  END IF;
  IF coalesce(cardinality(p_line_ids), 0) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'invalid_lines';
  END IF;
  SELECT * INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR p_profile_id IS NULL OR o.buyer_profile_id IS DISTINCT FROM p_profile_id THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF o.kind <> 'shop' THEN
    RAISE EXCEPTION 'not_shop';
  END IF;
  IF o.status <> 'paid' THEN
    RAISE EXCEPTION 'not_paid';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_line_ids) x(id)
              WHERE NOT EXISTS (SELECT 1 FROM public.order_lines l WHERE l.id = x.id AND l.order_id = o.id)) THEN
    RAISE EXCEPTION 'invalid_lines';
  END IF;

  -- The units left are handoutUnits' (extrasList.js), as on the order page.
  SELECT jsonb_agg(jsonb_build_object('lineId', l.id, 'name', x.name, 'variant', v.label,
                     'qty', l.qty - floor(f.back * l.qty::numeric / l.amount)::integer, 'amount', l.amount - f.back)
                   ORDER BY x.sort_order, x.name, v.sort_order, l.id)
    INTO v_items
    FROM public.order_lines l
    JOIN public.extra_variants v ON v.id = l.extra_variant_id
    JOIN public.extras x ON x.id = v.extra_id
   CROSS JOIN LATERAL (SELECT coalesce(sum(r.amount), 0)::integer AS back FROM public.refunds r
                        WHERE r.order_line_id = l.id AND r.dpay_status = 'accepted') f
   WHERE l.order_id = o.id AND l.id = ANY (p_line_ids) AND l.amount > f.back
     AND NOT EXISTS (SELECT 1 FROM public.shop_withdrawals w
                      WHERE w.order_id = o.id AND w.items @> jsonb_build_array(jsonb_build_object('lineId', l.id)));
  IF v_items IS NOT NULL THEN
    INSERT INTO public.shop_withdrawals (order_id, items, name, email)
    VALUES (o.id, v_items, btrim(p_name), lower(btrim(p_email)))
    RETURNING id INTO v_id;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('id', w.id, 'withdrawnAt', w.withdrawn_at, 'email', w.email, 'items', w.items,
                     'receipt', CASE WHEN w.receipt_sent_at IS NOT NULL THEN 'sent'
                                     WHEN w.receipt_failed_at IS NOT NULL OR w.withdrawn_at <= now() - interval '1 day' THEN 'failed'
                                     ELSE 'retry' END) ORDER BY w.withdrawn_at, w.id)
    INTO v_filed
    FROM public.shop_withdrawals w
   WHERE w.order_id = o.id
     AND EXISTS (SELECT 1 FROM unnest(p_line_ids) x(id)
                  WHERE w.items @> jsonb_build_array(jsonb_build_object('lineId', x.id)));
  IF v_filed IS NULL THEN
    RAISE EXCEPTION 'nothing_left';
  END IF;
  RETURN jsonb_build_object('created', v_id, 'withdrawals', v_filed);
END $$;
REVOKE EXECUTE ON FUNCTION public.file_shop_withdrawal(uuid, uuid, uuid[], text, text) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.file_shop_withdrawal(uuid, uuid, uuid[], text, text) TO service_role;

-- ---------------------------------------------------------------- claim_shop_withdrawal_mails

-- Claims the statements whose e-mail SendGrid has not accepted, 15 minutes after the last claim (after the
-- statement when nobody claimed it): no answer, a refusal for now, or a function that died. Unlike a payment
-- confirmation it may arrive twice: that does no harm, and a missing receipt breaches a duty. `last`: the
-- statement is 6 hours old, so this try is the last one. Nothing is claimed a day after the statement, so a try
-- that never gets to its stamp cannot repeat without end (registration-jobs then gives it up with its alert).
-- p_mail: 'receipt' (to the buyer, never for an erased address) or 'club' (also after the buyer deleted the
-- account: the club still has to answer it).
CREATE FUNCTION public.claim_shop_withdrawal_mails(p_mail text, p_limit integer)
  RETURNS TABLE(withdrawal_id uuid, last boolean)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = ''
AS $$
BEGIN
  IF p_mail IS NULL OR p_mail NOT IN ('receipt', 'club') THEN
    RAISE EXCEPTION 'invalid_mail';
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT w.id FROM public.shop_withdrawals w
     WHERE w.withdrawn_at > now() - interval '1 day'
       AND CASE p_mail
             WHEN 'receipt' THEN w.receipt_sent_at IS NULL AND w.receipt_failed_at IS NULL AND w.email IS NOT NULL
                             AND coalesce(w.receipt_claimed_at, w.withdrawn_at) <= now() - interval '15 minutes'
             ELSE w.club_sent_at IS NULL AND w.club_failed_at IS NULL
                  AND coalesce(w.club_claimed_at, w.withdrawn_at) <= now() - interval '15 minutes'
           END
     ORDER BY w.withdrawn_at
     LIMIT greatest(p_limit, 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.shop_withdrawals w
     SET receipt_claimed_at = CASE p_mail WHEN 'receipt' THEN now() ELSE w.receipt_claimed_at END,
         club_claimed_at    = CASE p_mail WHEN 'club' THEN now() ELSE w.club_claimed_at END
    FROM due WHERE w.id = due.id
  RETURNING w.id, w.withdrawn_at <= now() - interval '6 hours';
END $$;
REVOKE EXECUTE ON FUNCTION public.claim_shop_withdrawal_mails(text, integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_shop_withdrawal_mails(text, integer) TO service_role;

-- ---------------------------------------------------------------- claim_shop_pickup_notices (from 20261231140000)

CREATE OR REPLACE FUNCTION public.claim_shop_pickup_notices(p_limit integer)
  RETURNS TABLE(order_id uuid, before jsonb, after jsonb)
  LANGUAGE sql
  SECURITY DEFINER
  SET search_path = ''
AS $$
  WITH races AS MATERIALIZED (
    SELECT rs.event_id, public.registration_shop_pickup(rs.event_id) AS pickup
      FROM public.registration_settings rs
     WHERE rs.state IN ('published', 'closed')
       AND rs.event_date >= (now() AT TIME ZONE 'Europe/Warsaw')::date
       AND EXISTS (SELECT 1 FROM public.orders o
                    WHERE o.event_id = rs.event_id AND o.kind = 'shop' AND o.status = 'paid')
  ), due AS (
    SELECT o.id, coalesce(o.pickup_told, a.detail) AS known, r.pickup
      FROM public.orders o
      JOIN races r ON r.event_id = o.event_id
      -- The buyer's newest tick: one row per order, however often they ticked.
      CROSS JOIN LATERAL (SELECT t.detail FROM public.order_acceptances t
                           WHERE t.order_id = o.id AND t.kind = 'pickup_only'
                           ORDER BY t.accepted_at DESC, t.id DESC LIMIT 1) a
     WHERE o.kind = 'shop' AND o.status = 'paid' AND o.buyer_email IS NOT NULL
       AND o.confirmation_sent_at <= now() - interval '5 minutes'
       AND coalesce(o.pickup_told, a.detail) <> r.pickup
       AND EXISTS (SELECT 1 FROM public.order_lines l
                    WHERE l.order_id = o.id
                      AND l.amount > (SELECT coalesce(sum(f.amount), 0) FROM public.refunds f
                                       WHERE f.order_line_id = l.id AND f.dpay_status = 'accepted')
                      -- Changed here (withdrawal): nor a line the buyer has withdrawn from.
                      AND NOT EXISTS (SELECT 1 FROM public.shop_withdrawals w
                                       WHERE w.order_id = o.id AND w.items @> jsonb_build_array(jsonb_build_object('lineId', l.id))))
     ORDER BY o.paid_at
     LIMIT greatest(p_limit, 0)
       FOR UPDATE OF o SKIP LOCKED
  )
  UPDATE public.orders o SET pickup_told = due.pickup, pickup_notice_sent_at = now()
    FROM due WHERE o.id = due.id
  RETURNING o.id, due.known, due.pickup
$$;
REVOKE EXECUTE ON FUNCTION public.claim_shop_pickup_notices(integer) FROM public, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.claim_shop_pickup_notices(integer) TO service_role;

-- ---------------------------------------------------------------- the receipt's kind (from 20261231121000)

-- The list equals KINDS in supabase/functions/_shared/emailTags.js. The e-mail to the club carries no tags,
-- like every notice to a club.
ALTER TABLE public.email_delivery_events DROP CONSTRAINT email_delivery_events_kind_check;
ALTER TABLE public.email_delivery_events ADD CONSTRAINT email_delivery_events_kind_check CHECK (kind IN (
  'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
  'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
  'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
  'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
  'team_swap', 'organizer_message', 'change_notice',
  'voucher_confirmation', 'voucher_reminder', 'voucher_refunded', 'voucher_entry_cancelled',
  'shop_confirmation', 'shop_pickup_changed', 'shop_withdrawal_receipt'
));
