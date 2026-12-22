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

CREATE FUNCTION public.alert_club_payout_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_club uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.club_id ELSE NEW.club_id END;
  v_old  text := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.iban END;
  v_new  text := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.iban END;
BEGIN
  -- A row moved to another club changes where that club is paid, whatever its IBAN.
  IF TG_OP = 'UPDATE' AND OLD.club_id <> NEW.club_id THEN
    v_old := NULL;
  END IF;
  IF v_old IS NOT DISTINCT FROM v_new THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.operator_alerts (kind, payload)
  VALUES ('payout_changed', jsonb_build_object(
    'scope', 'club', 'clubId', v_club,
    'club', (SELECT c.name FROM public.clubs c WHERE c.id = v_club),
    'old', public.registration_mask_iban(v_old), 'new', public.registration_mask_iban(v_new),
    'panel', EXISTS (SELECT 1 FROM public.club_payout_history h
                      WHERE h.club_id = v_club AND h.changed_at = now() AND h.new->>'iban' IS NOT DISTINCT FROM v_new),
    'due', public.registration_payouts_due(v_club, NULL)));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'payout_changed alert not stored (club %): %', v_club, SQLERRM;
  RETURN NULL;
END $$;

CREATE FUNCTION public.alert_event_payout_changed() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_event uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.event_id ELSE NEW.event_id END;
  v_omode text := CASE WHEN TG_OP = 'INSERT' THEN 'club' ELSE OLD.payout_mode END;
  v_nmode text := CASE WHEN TG_OP = 'DELETE' THEN 'club' ELSE NEW.payout_mode END;
  v_old   text := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE OLD.payout_iban END;
  v_new   text := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE NEW.payout_iban END;
  v_who   boolean := false; -- the recipient's name or tax id changed
  v_club  uuid;
  v_name  text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    v_who := (OLD.payout_recipient, OLD.payout_tax_id) IS DISTINCT FROM (NEW.payout_recipient, NEW.payout_tax_id);
  END IF;
  -- No row means the club's own account, so a first row saying 'club' changes nothing.
  IF v_omode = v_nmode AND v_old IS NOT DISTINCT FROM v_new AND NOT v_who THEN
    RETURN NULL;
  END IF;
  SELECT rs.club_id, rs.name INTO v_club, v_name FROM public.registration_settings rs WHERE rs.event_id = v_event;
  INSERT INTO public.operator_alerts (kind, payload)
  VALUES ('payout_changed', jsonb_build_object(
    'scope', 'event', 'clubId', v_club, 'eventId', v_event,
    'club', (SELECT c.name FROM public.clubs c WHERE c.id = v_club), 'event', v_name,
    'oldMode', v_omode, 'newMode', v_nmode,
    'old', public.registration_mask_iban(v_old), 'new', public.registration_mask_iban(v_new),
    'recipientChanged', v_who,
    'panel', EXISTS (SELECT 1 FROM public.event_payout_history h
                      WHERE h.event_id = v_event AND h.changed_at = now() AND h.new->>'payout_mode' = v_nmode
                        AND h.new->>'payout_iban' IS NOT DISTINCT FROM v_new),
    'due', public.registration_payouts_due(v_club, v_event)));
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'payout_changed alert not stored (event %): %', v_event, SQLERRM;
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
