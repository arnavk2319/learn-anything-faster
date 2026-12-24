CREATE TYPE "public"."membership_role" AS ENUM('learner', 'tenant_admin');--> statement-breakpoint
CREATE TYPE "public"."membership_status" AS ENUM('invited', 'active', 'deactivated');--> statement-breakpoint
CREATE TYPE "public"."org_status" AS ENUM('active', 'suspended');--> statement-breakpoint
CREATE TABLE "memberships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "membership_role" DEFAULT 'learner' NOT NULL,
	"status" "membership_status" DEFAULT 'invited' NOT NULL,
	"deactivated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memberships_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "memberships_tenant_user_key" UNIQUE("tenant_id","user_id"),
	CONSTRAINT "memberships_deactivated_consistent" CHECK (("memberships"."status" = 'deactivated') = ("memberships"."deactivated_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "organisations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"status" "org_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "organisations_slug_key" UNIQUE("slug"),
	CONSTRAINT "organisations_name_len" CHECK (length(btrim("organisations"."name")) between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "tenant_slugs" (
	"slug" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tenant_slugs_tenant_id_key" UNIQUE("tenant_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_key" UNIQUE("email"),
	CONSTRAINT "users_email_lower" CHECK ("users"."email" = lower("users"."email")),
	CONSTRAINT "users_email_shape" CHECK ("users"."email" ~ '^[^@\s]+@[^@\s]+$')
);
--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_organisations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organisations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tenant_slugs" ADD CONSTRAINT "tenant_slugs_tenant_id_organisations_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organisations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" USING btree ("user_id");--> statement-breakpoint
-- ===== Hand-written SQL (T-129 design s2; Drizzle does not emit these) =====
-- Slug rules on organisations (3 to 63 chars, no double hyphen, not reserved).
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_slug_format" CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$');--> statement-breakpoint
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_slug_no_double_hyphen" CHECK (position('--' in slug) = 0);--> statement-breakpoint
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_slug_not_reserved" CHECK (slug NOT IN (
  'www','app','auth','api','admin','root','mail','smtp','imap','ftp','ns1','ns2',
  'static','assets','cdn','docs','help','support','status','blog','billing',
  'login','logout','signup','sso','oauth','callback','internal','staging','dev',
  'test','demo','platform','tenant','tenants','learn','roadmap','t','for-teams'
));--> statement-breakpoint
-- Same rules on the identity-class slug lookup table.
ALTER TABLE "tenant_slugs" ADD CONSTRAINT "tenant_slugs_slug_format" CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$');--> statement-breakpoint
ALTER TABLE "tenant_slugs" ADD CONSTRAINT "tenant_slugs_slug_no_double_hyphen" CHECK (position('--' in slug) = 0);--> statement-breakpoint
ALTER TABLE "tenant_slugs" ADD CONSTRAINT "tenant_slugs_slug_not_reserved" CHECK (slug NOT IN (
  'www','app','auth','api','admin','root','mail','smtp','imap','ftp','ns1','ns2',
  'static','assets','cdn','docs','help','support','status','blog','billing',
  'login','logout','signup','sso','oauth','callback','internal','staging','dev',
  'test','demo','platform','tenant','tenants','learn','roadmap','t','for-teams'
));--> statement-breakpoint
-- Immutable slug (plain plpgsql, caller's rights; not security definer).
CREATE FUNCTION organisations_slug_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug THEN
    RAISE EXCEPTION 'slug is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER organisations_slug_immutable_trg BEFORE UPDATE OF slug ON "organisations"
  FOR EACH ROW EXECUTE FUNCTION organisations_slug_immutable();--> statement-breakpoint
CREATE TRIGGER tenant_slugs_slug_immutable_trg BEFORE UPDATE OF slug ON "tenant_slugs"
  FOR EACH ROW EXECUTE FUNCTION organisations_slug_immutable();--> statement-breakpoint
-- RLS: shipped but not the v1 enforcement layer (ADR-0021 amendment). Strict form: errors 22P02 if app.tenant_id is unset.
-- users and tenant_slugs: deliberately no RLS (identity class).
ALTER TABLE "organisations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "organisations" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY organisations_tenant_isolation ON "organisations"
  USING (id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
ALTER TABLE "memberships" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "memberships" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY memberships_tenant_isolation ON "memberships"
  USING (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);--> statement-breakpoint
-- Grants: DML only, no TRUNCATE, no DDL. Guarded: the runtime role is created by the human at the v2 gate.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON organisations, memberships TO laf_runtime;
    GRANT SELECT, INSERT ON users, tenant_slugs TO laf_runtime;
  END IF;
END $$;--> statement-breakpoint
REVOKE ALL ON "organisations", "memberships", "users", "tenant_slugs" FROM PUBLIC;--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;