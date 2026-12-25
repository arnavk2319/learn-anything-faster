CREATE TYPE "public"."progress_state" AS ENUM('opened', 'done');--> statement-breakpoint
CREATE TABLE "progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"topic_id" text NOT NULL,
	"state" "progress_state" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "progress_membership_topic_key" UNIQUE("membership_id","topic_id")
);
--> statement-breakpoint
ALTER TABLE "memberships" ADD COLUMN "progress_imported_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_topic_id_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."topics"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_membership_tenant_fk" FOREIGN KEY ("tenant_id","membership_id") REFERENCES "public"."memberships"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "progress_tenant_topic_idx" ON "progress" USING btree ("tenant_id","topic_id");
--> statement-breakpoint
ALTER TABLE "progress" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "progress" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY progress_tenant_isolation ON "progress"
  USING      (tenant_id = current_setting('app.tenant_id')::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id')::uuid);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "progress" TO laf_runtime;
  END IF;
END $$;
