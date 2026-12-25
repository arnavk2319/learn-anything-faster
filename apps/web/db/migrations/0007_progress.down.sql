-- Down for 0007 (T-146): removes the progress table (its policy and grants go with it), the enum and the marker column.
DROP TABLE IF EXISTS "progress";
--> statement-breakpoint
DROP TYPE IF EXISTS "progress_state";
--> statement-breakpoint
ALTER TABLE "memberships" DROP COLUMN IF EXISTS "progress_imported_at";
