-- Gift voucher, task 7: the registration cannot close before an active gift voucher stops working.
--
-- Recreated (body from the newest definition, every change marked „Changed here (gift voucher)”):
--   * registration_check_locks (from 20261105090000_consent_minors_only.sql): a basics value with
--     closes_at earlier than the latest valid_until of a voucher that holds a place (holds_slot: paid,
--     not redeemed, not expired; a pending redemption still holds) raises voucher_window_locked, with
--     that valid_until as the DETAIL (the edge functions word the date). It runs at staging and again
--     in publish_registration_changes, after that function has locked the event's competitions and
--     settings row: registration_confirm_voucher takes the competition row first, so a voucher
--     confirmed meanwhile is either visible here or capped at the new closes_at.
--   Hiding, repricing and a limit below taken + held were already refused through
--   registration_competition_in_use and apply_registration_section (20261221100000).

CREATE OR REPLACE FUNCTION public.registration_check_locks(p_event_id uuid, p_section text, p_value jsonb) RETURNS void
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
DECLARE
  v_rs   public.registration_settings%ROWTYPE;
  v_item jsonb;
  v_comp public.competitions%ROWTYPE;
  v_mode text;
  v_old  integer;
  v_today    date := (now() AT TIME ZONE 'Europe/Warsaw')::date;
  v_cur      uuid;
  v_cur_ends date;
  v_tiered   boolean;
  v_until    timestamptz; -- Changed here (gift voucher)
BEGIN
  SELECT * INTO v_rs FROM public.registration_settings WHERE event_id = p_event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;

  IF p_section = 'basics' AND p_value ? 'slug' AND p_value->>'slug' IS DISTINCT FROM v_rs.slug THEN
    RAISE EXCEPTION 'immutable';
  END IF;
  IF p_section = 'timing' AND p_value ? 'timing_mode' AND p_value->>'timing_mode' IS DISTINCT FROM v_rs.timing_mode THEN
    RAISE EXCEPTION 'immutable';
  END IF;
  -- Changed here (gift voucher): an active gift voucher's valid_until never moves, so the
  -- registration cannot close before the latest one (owner decision 2026-12-20).
  IF p_section = 'basics' AND p_value ? 'closes_at' AND p_value->>'closes_at' IS NOT NULL THEN
    SELECT max(v.valid_until) INTO v_until FROM public.vouchers v
     WHERE v.event_id = p_event_id AND v.gift_order_id IS NOT NULL AND v.holds_slot;
    IF v_until IS NOT NULL AND (p_value->>'closes_at')::timestamptz < v_until THEN
      RAISE EXCEPTION 'voucher_window_locked'
        USING DETAIL = to_char(v_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
    END IF;
  END IF;
  -- A custom consent somebody accepted stays, word for word (P2-R30). Changed here: and
  -- keeps whom it applies to (minors_only).
  IF p_section = 'form' AND p_value ? 'consents' THEN
    IF EXISTS (
      SELECT 1 FROM public.event_consents ec
       WHERE ec.event_id = p_event_id AND ec.kind = 'custom'
         AND EXISTS (SELECT 1 FROM public.consent_acceptances ca WHERE ca.consent_id = ec.id)
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'consents') AS k
                          WHERE k->>'id' = ec.id::text AND k->>'text' = ec.text
                            AND coalesce((k->>'minorsOnly')::boolean, false) = ec.minors_only)) THEN
      RAISE EXCEPTION 'consent_locked';
    END IF;
  END IF;
  -- A pending team has frozen its size and its legs (ruling 5, D5-16).
  IF p_section = 'form' AND p_value ? 'leg_order' THEN
    IF EXISTS (
      SELECT 1 FROM jsonb_object_keys(p_value->'leg_order') AS k
       WHERE NOT EXISTS (SELECT 1 FROM public.competitions c
                          WHERE c.category_id = k::uuid AND c.event_id = p_event_id)) THEN
      RAISE EXCEPTION 'foreign_id';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_each(p_value->'leg_order') AS e
        JOIN public.competitions c ON c.category_id = e.key::uuid
       WHERE (e.value)::text::boolean IS DISTINCT FROM c.leg_order_enabled
         AND public.registration_competition_in_use(c.category_id)) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
  END IF;
  -- Ruling 10: an extra with a sold variant keeps its price and stays; a sold variant stays, its
  -- stock at least what sold. publish_registration_changes calls this again with the variants
  -- locked, and apply_registration_section's writing statements check it a third time.
  IF p_section = 'extras' THEN
    -- Staged ids are this event's (apply checks them again, with the images).
    IF EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x
          WHERE x->>'id' IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.extras e WHERE e.id = (x->>'id')::uuid AND e.event_id = p_event_id))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements(x->'variants') AS v
          WHERE v->>'id' IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.extra_variants ev
                             WHERE ev.id = (v->>'id')::uuid AND ev.extra_id::text IS NOT DISTINCT FROM x->>'id'))
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements_text(x->'category_ids') AS c
          WHERE NOT EXISTS (SELECT 1 FROM public.competitions k WHERE k.category_id = c::uuid AND k.event_id = p_event_id)) THEN
      RAISE EXCEPTION 'foreign_id';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.extras e
       WHERE e.event_id = p_event_id
         AND EXISTS (SELECT 1 FROM public.extra_variants ev WHERE ev.extra_id = e.id AND ev.sold > 0)
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x
                          WHERE x->>'id' = e.id::text AND (x->>'price')::integer = e.price)) THEN
      RAISE EXCEPTION 'extra_locked';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.extra_variants ev JOIN public.extras e ON e.id = ev.extra_id
       WHERE e.event_id = p_event_id AND ev.sold > 0
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS x, jsonb_array_elements(x->'variants') AS v
                          WHERE x->>'id' = e.id::text AND v->>'id' = ev.id::text
                            AND (v->>'stock')::integer >= ev.sold)) THEN
      RAISE EXCEPTION 'extra_locked';
    END IF;
    RETURN;
  END IF;
  IF p_section <> 'competitions' THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_value->'items') AS i
     WHERE i->>'category_id' IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.competitions c
                        WHERE c.category_id = (i->>'category_id')::uuid AND c.event_id = p_event_id)) THEN
    RAISE EXCEPTION 'foreign_id';
  END IF;
  -- After publish a competition is hidden, never deleted.
  IF EXISTS (
    SELECT 1 FROM public.competitions c
     WHERE c.event_id = p_event_id
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'items') AS i
                        WHERE (i->>'category_id')::uuid = c.category_id)) THEN
    RAISE EXCEPTION 'competition_locked';
  END IF;

  v_mode := coalesce(p_value->>'pricing_mode', v_rs.pricing_mode);
  IF v_mode IS DISTINCT FROM v_rs.pricing_mode
     AND EXISTS (SELECT 1 FROM public.competitions c
                 WHERE c.event_id = p_event_id AND public.registration_competition_in_use(c.category_id)) THEN
    RAISE EXCEPTION 'price_locked';
  END IF;

  -- Ruling 9, tiered staying tiered, against the Warsaw day of this call (at staging, and again
  -- at „Opublikuj zmiany”, D7-2). Once any competition is in use, the past tiers and the current
  -- one keep their dates and stay; a future tier, new or moved, ends after the current one.
  v_tiered := v_mode = 'tiered' AND v_rs.pricing_mode = 'tiered';
  IF v_tiered THEN
    SELECT t.o_id, t.o_ends_on INTO v_cur, v_cur_ends FROM public.registration_current_tier(p_event_id) t;
    IF EXISTS (SELECT 1 FROM public.competitions c
                WHERE c.event_id = p_event_id AND public.registration_competition_in_use(c.category_id)) THEN
      IF EXISTS (
        SELECT 1 FROM public.price_tiers t
         WHERE t.event_id = p_event_id AND (t.id = v_cur OR t.ends_on < v_today)
           AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_value->'tiers') AS s
                            WHERE s->>'id' = t.id::text AND (s->>'ends_on')::date IS NOT DISTINCT FROM t.ends_on)) THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_value->'tiers') AS s
         WHERE s->>'ends_on' IS NOT NULL
           AND (v_cur_ends IS NULL OR (s->>'ends_on')::date <= v_cur_ends)
           AND NOT EXISTS (SELECT 1 FROM public.price_tiers t
                            WHERE t.event_id = p_event_id AND t.id::text = s->>'id'
                              AND (t.id = v_cur OR t.ends_on < v_today))) THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
    END IF;
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_value->'items') LOOP
    CONTINUE WHEN v_item->>'category_id' IS NULL;
    SELECT * INTO v_comp FROM public.competitions WHERE category_id = (v_item->>'category_id')::uuid;
    CONTINUE WHEN NOT public.registration_competition_in_use(v_comp.category_id);
    IF v_item ? 'kind' AND v_item->>'kind' IS DISTINCT FROM v_comp.kind THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF v_item ? 'hidden' AND (v_item->>'hidden')::boolean IS DISTINCT FROM (v_comp.hidden_at IS NOT NULL) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF (v_item ? 'team_min' AND (v_item->>'team_min')::integer IS DISTINCT FROM v_comp.team_min)
       OR (v_item ? 'team_max' AND (v_item->>'team_max')::integer IS DISTINCT FROM v_comp.team_max) THEN
      RAISE EXCEPTION 'competition_locked';
    END IF;
    IF v_mode = 'fixed' THEN
      SELECT p.amount INTO v_old
        FROM public.competition_prices p JOIN public.price_tiers t ON t.id = p.tier_id
       WHERE p.category_id = v_comp.category_id AND t.ends_on IS NULL
       ORDER BY t.sort_order LIMIT 1;
      IF (v_item->>'price')::integer IS DISTINCT FROM v_old THEN
        RAISE EXCEPTION 'price_locked';
      END IF;
    END IF;
    -- Ruling 9: a competition in use keeps the amounts of its past tiers and of the current one.
    IF v_tiered AND EXISTS (
      SELECT 1 FROM public.competition_prices p JOIN public.price_tiers t ON t.id = p.tier_id
       WHERE p.category_id = v_comp.category_id AND (t.id = v_cur OR t.ends_on < v_today)
         AND (v_item->'prices'->>(t.id::text))::integer IS DISTINCT FROM p.amount) THEN
      RAISE EXCEPTION 'price_locked';
    END IF;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION public.registration_check_locks(uuid, text, jsonb) FROM public, anon, authenticated, service_role;
