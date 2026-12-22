-- The operator hears of the two ways money can leave to the wrong place:
--   payout_changed  the account a club or an event is paid to changed (club_payout_details.iban;
--                   event_payout_details mode, recipient, tax id or IBAN; a deleted row too)
--   refund_made     dpay accepted an organizer refund (kind 'organizer': „Zwróć wpłatę”, a cheaper
--                   competition change, a refund recorded by hand). An automatic refund already
--                   raises late_refund / double_payment when it is decided.
--
-- The payout notice used to go only to the club owner's address, the same mailbox that receives the
-- login code. Triggers, not the edge functions, so a write past the panel (service_role key, SQL
-- editor) is alerted as well; `panel` says whether save_club_payout / save_event_payout wrote it (its
-- history row carries the same transaction time). registration-jobs e-mails the rows within 15 min.
--
-- Payloads hold masked accounts and the names of the club and the event, never a person's data or a
-- full account number. A failed alert is a WARNING: it never blocks the payout form or a refund.
-- Supabase-only tables: no Drizzle migration.

CREATE FUNCTION public.registration_mask_iban(p_iban text) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  -- A value too short to be an account (only a direct write can store one) is hidden whole.
  SELECT CASE WHEN nullif(p_iban, '') IS NULL THEN NULL
              WHEN char_length(p_iban) < 16 THEN '…'
              ELSE left(p_iban, 4) || ' … ' || right(p_iban, 4) END
$$;

-- Paid events of a club whose payout is due about now (agreement §7 ust. 2: within 7 days of the
-- race; 30 days back for one paid late). With p_event_id only that event; without it only the events
-- paid to the club's own account.
CREATE FUNCTION public.registration_payouts_due(p_club_id uuid, p_event_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('name', rs.name, 'date', rs.event_date) ORDER BY rs.event_date), '[]'::jsonb)
    FROM public.registration_settings rs
    LEFT JOIN public.event_payout_details d ON d.event_id = rs.event_id
   WHERE rs.club_id = p_club_id
     AND rs.state <> 'draft'
     AND (now() AT TIME ZONE 'Europe/Warsaw')::date BETWEEN rs.event_date - 7 AND rs.event_date + 30
     AND EXISTS (SELECT 1 FROM public.orders o WHERE o.event_id = rs.event_id AND o.status = 'paid')
     AND CASE WHEN p_event_id IS NULL THEN coalesce(d.payout_mode, 'club') = 'club' ELSE rs.event_id = p_event_id END
$$;

-- One payout_changed row. p_event_id null = the club's own account. Internal: the triggers below.
CREATE FUNCTION public.registration_store_payout_alert(p_club_id uuid, p_event_id uuid, p_details jsonb,
                                                       p_old text, p_new text, p_panel boolean) RETURNS void
  LANGUAGE sql SET search_path = ''
AS $$
  INSERT INTO public.operator_alerts (kind, payload)
  VALUES ('payout_changed', p_details || jsonb_build_object(
    'clubId', p_club_id, 'club', (SELECT c.name FROM public.clubs c WHERE c.id = p_club_id),
    'old', public.registration_mask_iban(p_old), 'new', public.registration_mask_iban(p_new),
    'ibanChanged', p_old IS DISTINCT FROM p_new, 'panel', p_panel,
    'due', public.registration_payouts_due(p_club_id, p_event_id)))
$$;

CREATE FUNCTION public.alert_club_payout_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_old text := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.iban END;
  v_new text := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.iban END;
BEGIN
  -- A row moved to another club (never by the panel): one club lost its account, the other got it.
  IF TG_OP = 'UPDATE' AND OLD.club_id <> NEW.club_id THEN
    PERFORM public.registration_store_payout_alert(OLD.club_id, NULL, '{"scope": "club"}', v_old, NULL, false);
    PERFORM public.registration_store_payout_alert(NEW.club_id, NULL, '{"scope": "club"}', NULL, v_new, false);
    RETURN NULL;
  END IF;
  IF v_old IS DISTINCT FROM v_new THEN
    PERFORM public.registration_store_payout_alert(coalesce(NEW.club_id, OLD.club_id), NULL, '{"scope": "club"}', v_old, v_new,
      TG_OP <> 'DELETE' AND EXISTS (SELECT 1 FROM public.club_payout_history h
        WHERE h.club_id = NEW.club_id AND h.changed_at = now() AND h.new->>'iban' IS NOT DISTINCT FROM v_new));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'payout_changed alert not stored (club %): %', coalesce(NEW.club_id, OLD.club_id), SQLERRM;
  RETURN NULL;
END $$;

-- No row means the club's own account, so a first row saying 'club' changes nothing, and a deleted or
-- moved row puts its event back on the club's account.
CREATE FUNCTION public.alert_event_payout_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_moved boolean := TG_OP = 'UPDATE' AND OLD.event_id <> NEW.event_id;
  -- What this event had before: its old row, or the club's account when it had none.
  v_omode text := CASE WHEN TG_OP = 'UPDATE' AND NOT v_moved THEN OLD.payout_mode ELSE 'club' END;
  v_old   text := CASE WHEN TG_OP = 'UPDATE' AND NOT v_moved THEN OLD.payout_iban END;
  v_who   boolean; -- another recipient or tax id on the same event, both times its own account
  v_event record;
BEGIN
  IF TG_OP = 'DELETE' OR v_moved THEN
    IF OLD.payout_mode <> 'club' THEN
      SELECT rs.club_id, rs.name INTO v_event FROM public.registration_settings rs WHERE rs.event_id = OLD.event_id;
      PERFORM public.registration_store_payout_alert(v_event.club_id, OLD.event_id, jsonb_build_object(
        'scope', 'event', 'eventId', OLD.event_id, 'event', v_event.name,
        'oldMode', OLD.payout_mode, 'newMode', 'club', 'recipientChanged', false), OLD.payout_iban, NULL, false);
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN NULL;
    END IF;
  END IF;
  v_who := TG_OP = 'UPDATE' AND NOT v_moved AND OLD.payout_mode = 'custom' AND NEW.payout_mode = 'custom'
    AND (OLD.payout_recipient, OLD.payout_tax_id) IS DISTINCT FROM (NEW.payout_recipient, NEW.payout_tax_id);
  IF v_who OR NEW.payout_mode <> v_omode OR NEW.payout_iban IS DISTINCT FROM v_old THEN
    SELECT rs.club_id, rs.name INTO v_event FROM public.registration_settings rs WHERE rs.event_id = NEW.event_id;
    PERFORM public.registration_store_payout_alert(v_event.club_id, NEW.event_id, jsonb_build_object(
      'scope', 'event', 'eventId', NEW.event_id, 'event', v_event.name,
      'oldMode', v_omode, 'newMode', NEW.payout_mode,
      'recipientChanged', v_who), v_old, NEW.payout_iban,
      EXISTS (SELECT 1 FROM public.event_payout_history h
               WHERE h.event_id = NEW.event_id AND h.changed_at = now() AND h.new->>'payout_mode' = NEW.payout_mode
                 AND h.new->>'payout_iban' IS NOT DISTINCT FROM NEW.payout_iban));
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'payout_changed alert not stored (event %): %', coalesce(NEW.event_id, OLD.event_id), SQLERRM;
  RETURN NULL;
END $$;

CREATE FUNCTION public.alert_refund_made() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.dpay_status = 'accepted' THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.operator_alerts (kind, order_id, payload, dedupe_key)
  SELECT 'refund_made', NEW.order_id, jsonb_build_object(
           'refundId', NEW.id, 'grosze', NEW.amount, 'event', rs.name, 'club', c.name,
           'source', CASE WHEN NEW.reason = 'external' THEN 'external'
                          WHEN NEW.change_to_category_id IS NOT NULL THEN 'competition_change'
                          ELSE 'organizer' END),
         'refund_made:' || NEW.id
    FROM public.orders o
    JOIN public.registration_settings rs ON rs.event_id = o.event_id
    LEFT JOIN public.clubs c ON c.id = rs.club_id
   WHERE o.id = NEW.order_id
  ON CONFLICT ON CONSTRAINT operator_alerts_dedupe_key_key DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'refund_made alert not stored (refund %): %', NEW.id, SQLERRM;
  RETURN NULL;
END $$;

REVOKE EXECUTE ON FUNCTION public.registration_mask_iban(text)          FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.registration_payouts_due(uuid, uuid)  FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.registration_store_payout_alert(uuid, uuid, jsonb, text, text, boolean) FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.alert_club_payout_changed()           FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.alert_event_payout_changed()          FROM public, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.alert_refund_made()                   FROM public, anon, authenticated;

-- Deferred to commit: the save RPCs write the history row after the details row.
CREATE CONSTRAINT TRIGGER club_payout_changed_alert
  AFTER INSERT OR UPDATE OR DELETE ON public.club_payout_details
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.alert_club_payout_changed();
CREATE CONSTRAINT TRIGGER event_payout_changed_alert
  AFTER INSERT OR UPDATE OR DELETE ON public.event_payout_details
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.alert_event_payout_changed();
CREATE TRIGGER refund_made_alert
  AFTER INSERT OR UPDATE OF dpay_status ON public.refunds
  FOR EACH ROW WHEN (NEW.kind = 'organizer' AND NEW.dpay_status = 'accepted')
  EXECUTE FUNCTION public.alert_refund_made();
