-- Loop length of a relay in any order, in metres (NULL: unknown, results show laps only).
-- Mirrors Supabase migration 20261206120000_team_lap_meters.sql.
ALTER TABLE "categories" ADD COLUMN IF NOT EXISTS "team_lap_meters" integer;
--> statement-breakpoint
ALTER TABLE "categories" DROP CONSTRAINT IF EXISTS "categories_team_lap_meters_check";
--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_team_lap_meters_check" CHECK ("team_lap_meters" > 0);
