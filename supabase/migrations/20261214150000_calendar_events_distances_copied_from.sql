-- A race with no distances borrows them from its previous edition at publish
-- (backend/src/lib/previousEditionDistances.js): "Bieg Tygrysa" 2027 had none
-- while the 2026 edition listed 2, 12, 20 and 30 km. This column names the
-- calendar_events row the distances were copied from; NULL means they came
-- from a source or a person.
--
-- run-publish and enricher sync treat copied distances as empty, so the first
-- distances the source publishes replace them and clear this column, as does an
-- admin edit of the distances.
--
-- No foreign key: deleting the edition copied from must not turn the copy into
-- real distances (ON DELETE SET NULL would). The table is service-role only
-- (20261117100000), so the column needs no grant.

ALTER TABLE public.calendar_events ADD COLUMN IF NOT EXISTS distances_copied_from uuid;

COMMENT ON COLUMN public.calendar_events.distances_copied_from IS
  'calendar_events.id of the previous edition whose distances run-publish copied; NULL = distances from a source or a person.';
