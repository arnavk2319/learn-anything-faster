ALTER TABLE "organisations" ADD COLUMN "logo_url" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD COLUMN "accent_color" text;--> statement-breakpoint
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_logo_url_shape" CHECK ("organisations"."logo_url" IS NULL OR (length("organisations"."logo_url") <= 500 AND "organisations"."logo_url" ~ '^https://[^s"<>]+$'));--> statement-breakpoint
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_accent_shape" CHECK ("organisations"."accent_color" IS NULL OR "organisations"."accent_color" ~ '^#[0-9a-f]{6}$');
--> statement-breakpoint
-- T-152 (hand-appended, guarded on the role): the runtime role may update only the two branding columns of
-- organisations. The table-level UPDATE from 0005 is revoked first (a column grant adds to a table grant, it never
-- narrows it), so name, slug and status stay owner-only. SELECT, INSERT, DELETE and the RLS policy are untouched.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    REVOKE UPDATE ON "organisations" FROM laf_runtime;
    GRANT UPDATE ("logo_url", "accent_color") ON "organisations" TO laf_runtime;
  END IF;
END $$;
