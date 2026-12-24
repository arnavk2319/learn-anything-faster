-- T-133 rollback: drops the two identity-class tables (sessions first; no other table references them).
DROP TABLE IF EXISTS "sessions";
--> statement-breakpoint
DROP TABLE IF EXISTS "login_tokens";
