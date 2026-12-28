-- T-152 down: restores the table-level UPDATE that 0005 granted, then removes the branding columns.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    REVOKE UPDATE ("logo_url", "accent_color", "status") ON "organisations" FROM laf_runtime;
    GRANT UPDATE ON "organisations" TO laf_runtime;
  END IF;
END $$;
ALTER TABLE "organisations" DROP CONSTRAINT IF EXISTS "organisations_logo_url_shape";
ALTER TABLE "organisations" DROP CONSTRAINT IF EXISTS "organisations_accent_shape";
ALTER TABLE "organisations" DROP COLUMN IF EXISTS "logo_url";
ALTER TABLE "organisations" DROP COLUMN IF EXISTS "accent_color";
