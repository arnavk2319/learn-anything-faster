CREATE TABLE "path_assignments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"from_role" text NOT NULL,
	"to_role" text NOT NULL,
	"assigned_by_membership_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "path_assignments_tenant_pair_key" UNIQUE("tenant_id","from_role","to_role"),
	CONSTRAINT "path_assignments_distinct_roles" CHECK ("path_assignments"."from_role" <> "path_assignments"."to_role")
);
--> statement-breakpoint
ALTER TABLE "path_assignments" ADD CONSTRAINT "path_assignments_from_role_roles_id_fk" FOREIGN KEY ("from_role") REFERENCES "public"."roles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "path_assignments" ADD CONSTRAINT "path_assignments_to_role_roles_id_fk" FOREIGN KEY ("to_role") REFERENCES "public"."roles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "path_assignments" ADD CONSTRAINT "path_assignments_assigned_by_membership_id_memberships_id_fk" FOREIGN KEY ("assigned_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "path_assignments" ADD CONSTRAINT "path_assignments_tenant_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."organisations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "path_assignments" ADD CONSTRAINT "path_assignments_assigned_by_fk" FOREIGN KEY ("tenant_id","assigned_by_membership_id") REFERENCES "public"."memberships"("tenant_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "path_assignments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "path_assignments" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY path_assignments_tenant_isolation ON "path_assignments"
  USING (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "path_assignments" TO laf_runtime;
  END IF;
END $$;
