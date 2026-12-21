-- Gift voucher, dual review of the code masking: the organizer sees a gift code masked (NBK-••••-••RM),
-- and organizer-vouchers' create/update answered code_taken when the club's own code clashed with one,
-- so a club could guess the masked code back. organizer-vouchers refuses a gift-shaped code first
-- (isGiftCodeShape in _shared/registration/giftVouchers.js); this trigger is the same rule in the
-- database, so no other route writes an organizer code of that shape.
--
-- The shape is registration_gift_code's (20261221120000_gift_voucher_confirm.sql): three of its
-- consonants, then two groups of four symbols of its 32-symbol alphabet. A gift voucher's own row
-- (gift_order_id set) is exempt. An UPDATE that keeps the code passes, so a code made before this rule
-- stays editable. BEFORE INSERT fires before the unique index, so a clash never answers code_taken.
-- A new function and trigger only; no existing function is recreated. Supabase-only table: no Drizzle
-- migration.

CREATE FUNCTION public.vouchers_gift_code_reserved() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = ''
AS $$
BEGIN
  IF NEW.gift_order_id IS NULL
     AND (TG_OP = 'INSERT' OR NEW.code IS DISTINCT FROM OLD.code)
     AND upper(NEW.code) ~ '^[BCDFGHJKLMNPQRSTVWXZ]{3}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$' THEN
    RAISE EXCEPTION 'gift_code_reserved';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.vouchers_gift_code_reserved() FROM public, anon, authenticated;

CREATE TRIGGER vouchers_gift_code_reserved
  BEFORE INSERT OR UPDATE OF code ON public.vouchers
  FOR EACH ROW EXECUTE FUNCTION public.vouchers_gift_code_reserved();
