-- consent_log: rows that can be stored, and that say what they are about.
-- user_id referenced auth.users, where this app creates no rows (custom cookie sessions; the accounts are
-- public.profiles), so every insert of the log-consent edge function failed on the foreign key and the
-- table is empty in production. It now references the account. ON DELETE SET NULL stays; accounts are
-- soft-deleted, and delete-my-account nulls ip_inet and user_agent on the person's rows itself.
-- kind tells the regulamin and privacy policy acceptance of the first login ('terms') from a choice on
-- the cookie banner ('cookies'). NULL = sent by a page opened before the column existed.
-- The dead auth.uid() policies stay, as decided in 20261111210000_registration_db_hardening.sql.
-- Supabase-only table: no Drizzle migration.
ALTER TABLE public.consent_log
  DROP CONSTRAINT consent_log_user_id_fkey,
  ADD CONSTRAINT consent_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN kind text CONSTRAINT consent_log_kind_check CHECK (kind IN ('terms', 'cookies'));
