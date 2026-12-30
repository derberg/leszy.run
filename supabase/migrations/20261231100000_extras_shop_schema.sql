-- Extras shop („Sklepik”), task 1: the schema and the pickup shown to buyers.
-- Spec: docs/superpowers/specs/2026-12-30-extras-shop-design.md.
--
--   * extras.shop_enabled („Można kupić bez zapisu”) and the product data Regulation (EU) 2023/988
--     Art. 19 asks for in an offer: producer, EU responsible person, warnings.
--   * orders.kind 'shop': an order of extras alone, with order_lines of kind 'extra' and no
--     registration. pickup_told: the last pickup e-mailed to its buyer, by the confirmation or by
--     „Zmiana odbioru”. pickup_notice_sent_at: when the last „Zmiana odbioru” was claimed.
--   * order_acceptances.kind 'pickup_only': the tick „odbiorę tylko na miejscu”, given again when the pickup
--     changes before the payment.
--   * registration_shop_pickup: where and when buyers collect.

-- ---------------------------------------------------------------- extras

ALTER TABLE public.extras
  ADD COLUMN shop_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN producer_name text CONSTRAINT extras_producer_name_check
    CHECK (char_length(producer_name) BETWEEN 1 AND 120 AND producer_name = btrim(producer_name)),
  ADD COLUMN producer_address text CONSTRAINT extras_producer_address_check
    CHECK (char_length(producer_address) BETWEEN 1 AND 200 AND producer_address = btrim(producer_address)),
  ADD COLUMN producer_email text CONSTRAINT extras_producer_email_check
    CHECK (char_length(producer_email) BETWEEN 1 AND 254 AND producer_email = btrim(producer_email)),
  -- Only when the producer is outside the EU.
  ADD COLUMN eu_responsible text CONSTRAINT extras_eu_responsible_check
    CHECK (char_length(eu_responsible) BETWEEN 1 AND 300 AND eu_responsible = btrim(eu_responsible)),
  ADD COLUMN safety_info text CONSTRAINT extras_safety_info_check
    CHECK (char_length(safety_info) BETWEEN 1 AND 1000 AND safety_info = btrim(safety_info));

-- The picture is required too, but by the section save and the publish checklist: deleting an upload
-- sets image_upload_id to null, which a CHECK here would turn into a failed delete.
ALTER TABLE public.extras
  ADD CONSTRAINT extras_shop_check CHECK (NOT shop_enabled OR (
    price > 0 AND producer_name IS NOT NULL AND producer_address IS NOT NULL AND producer_email IS NOT NULL));

-- ---------------------------------------------------------------- orders

ALTER TABLE public.orders DROP CONSTRAINT orders_kind_check;
ALTER TABLE public.orders
  -- { place, hours, date } last e-mailed to the buyer: written by the confirmation (orderFlow.js) and by
  -- „Zmiana odbioru” (claim_shop_pickup_notices), which also stamps pickup_notice_sent_at. Null: the
  -- buyer knows only what they ticked last (order_acceptances 'pickup_only').
  ADD COLUMN pickup_told jsonb,
  ADD COLUMN pickup_notice_sent_at timestamptz,
  ADD CONSTRAINT orders_kind_check CHECK (kind IN ('registration', 'surcharge', 'voucher', 'shop')),
  -- Goods alone: no entry, no donation, no price tier, never 0 zł.
  ADD CONSTRAINT orders_shop_check CHECK (kind <> 'shop' OR (
    entry_total = 0 AND donation = 0 AND total > 0 AND total = extras_total AND tier_id IS NULL));

-- ---------------------------------------------------------------- order_acceptances

ALTER TABLE public.order_acceptances DROP CONSTRAINT order_acceptances_kind_check;
ALTER TABLE public.order_acceptances
  ADD CONSTRAINT order_acceptances_kind_check
    CHECK (kind IN ('service_regulamin', 'gift_voucher_forfeit', 'pickup_only')),
  DROP CONSTRAINT order_acceptances_order_kind_key;
-- One row per kind, as before, except pickup_only: a further tick is a further row (add_payment_attempt),
-- the newest one (accepted_at) counts and the older ones stay as evidence.
CREATE UNIQUE INDEX order_acceptances_order_kind_key ON public.order_acceptances (order_id, kind) WHERE kind <> 'pickup_only';
CREATE INDEX order_acceptances_order_idx ON public.order_acceptances (order_id, kind);
COMMENT ON COLUMN public.order_acceptances.detail IS
  'As the buyer saw it. gift_voucher_forfeit: { validUntil }. pickup_only: { place, hours, date }.';

-- ---------------------------------------------------------------- registration_shop_pickup

-- { place, hours: [{ date, from, to, note }], date } from the live rows, or NULL when the place or
-- every office-hours row is missing. The one source of the pickup shown to buyers; it is compared with
-- jsonb equality, so the order of `hours` is total. JS twin for drafts: pickupOf (shop.js).
--
-- The place is the race office, as on the event page: its own address, or the event's place when the
-- office is there too. An office elsewhere with no address yet is a missing place, never the event's:
-- a buyer would be sent to the wrong address.
CREATE FUNCTION public.registration_shop_pickup(p_event_id uuid) RETURNS jsonb
  LANGUAGE sql
  STABLE
  SET search_path = ''
AS $$
  SELECT jsonb_build_object('place', w.place, 'hours', w.hours, 'date', to_char(w.event_date, 'YYYY-MM-DD'))
    FROM (
      SELECT rs.event_date,
             CASE WHEN rs.office_same_as_event
               THEN nullif(concat_ws(', ', nullif(btrim(rs.town_label), ''), nullif(btrim(rs.place_details), '')), '')
               ELSE nullif(btrim(rs.office_address), '')
             END AS place,
             (SELECT jsonb_agg(jsonb_build_object(
                       'date', to_char(h.starts_at AT TIME ZONE 'Europe/Warsaw', 'YYYY-MM-DD'),
                       'from', to_char(h.starts_at AT TIME ZONE 'Europe/Warsaw', 'HH24:MI'),
                       'to', to_char(h.ends_at AT TIME ZONE 'Europe/Warsaw', 'HH24:MI'),
                       'note', h.note)
                     ORDER BY h.starts_at, h.ends_at, h.note COLLATE "C" NULLS FIRST)
                FROM public.office_hours h WHERE h.event_id = rs.event_id) AS hours
        FROM public.registration_settings rs
       WHERE rs.event_id = p_event_id
    ) w
   WHERE w.place IS NOT NULL AND w.hours IS NOT NULL
$$;
REVOKE EXECUTE ON FUNCTION public.registration_shop_pickup(uuid) FROM public, anon, authenticated, service_role;
