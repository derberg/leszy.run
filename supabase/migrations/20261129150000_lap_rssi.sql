-- Relay in any order: reads weaker than this are still stored in gate_events and broadcast, and
-- otherwise ignored by the lap logic (baton arrival silence, baton passes, runner bursts). NULL =
-- off. On 2026-11-27 reads at -75…-81 dBm of a runner leaving with the baton broke the baton's
-- arrival silence and 7 of 37 laps were lost.
-- Hosts push and pull `events` whole, so this column must exist here before a host runs the
-- code that sends it. Local twin: backend/src/db/migrations/0046_lap_rssi.sql.
ALTER TABLE public.events
  ADD COLUMN IF NOT EXISTS lap_rssi_cdbm integer
  CHECK (lap_rssi_cdbm BETWEEN -9000 AND -3000);
