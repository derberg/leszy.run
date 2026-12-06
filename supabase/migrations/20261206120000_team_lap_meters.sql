-- Loop length of a relay in any order, in metres (NULL: unknown, results show laps only).
-- Local twin: backend/src/db/migrations/0048_team_lap_meters.sql. Ship this BEFORE any host runs
-- the code that pushes the column, or PostgREST refuses every categories push.
-- categories carries no column-level grants, so the table grant already covers the new column.
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS team_lap_meters integer
  CHECK (team_lap_meters > 0);
