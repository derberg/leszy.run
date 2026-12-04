-- A checkpoint that keeps every volunteer entry as its own row (relay gate: the same bib many
-- times, for checking laps). Default off: an ordinary checkpoint keeps one entry per bib.
-- Supabase twin: supabase/migrations/20261204120000_checkpoint_passes.sql.
ALTER TABLE "checkpoints" ADD COLUMN IF NOT EXISTS "record_every_pass" boolean NOT NULL DEFAULT false;
