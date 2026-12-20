-- Raw gate crossings are no longer readable with the publishable key.
--
-- "anon read gate_crossings" (USING (true), from the original schema) let anyone with the
-- public key read every confirmed crossing: participant id, gate, time and signal strength.
-- Nothing reads the table with that key: the public app shows `results`, and only the
-- timing hosts touch gate_crossings, through the service role (push in
-- backend/src/sync/supabase.js, delete of a removed event). 20261111210000 already revoked
-- INSERT, UPDATE and DELETE from anon and authenticated; this drops the read as well.

DROP POLICY IF EXISTS "anon read gate_crossings" ON public.gate_crossings;
REVOKE ALL ON public.gate_crossings FROM anon, authenticated;
