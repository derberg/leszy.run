-- A relay gate sees the same bib many times, but checkpoint_observations is UNIQUE (checkpoint_id,
-- bib_number) and feeds results. A checkpoint with record_every_pass keeps each volunteer entry in
-- checkpoint_passes instead; nothing reads that table for results, laps or standings.
ALTER TABLE public.checkpoints
  ADD COLUMN IF NOT EXISTS record_every_pass boolean NOT NULL DEFAULT false;

CREATE TABLE public.checkpoint_passes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checkpoint_id uuid NOT NULL REFERENCES public.checkpoints(id) ON DELETE CASCADE,
  bib_number    int  NOT NULL CHECK (bib_number BETWEEN 1 AND 99999),
  observed_at   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX checkpoint_passes_checkpoint_observed_idx
  ON public.checkpoint_passes (checkpoint_id, observed_at);

ALTER TABLE public.checkpoint_passes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.checkpoint_passes FROM anon, authenticated;

COMMENT ON TABLE public.checkpoint_passes IS
  'Every volunteer entry at a checkpoint with record_every_pass (relay changeovers). Written only by the checkpoint-write edge function; never results.';
