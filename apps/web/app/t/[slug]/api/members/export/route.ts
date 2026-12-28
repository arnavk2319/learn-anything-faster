import { tenantResource, withAuthz } from "@/lib/authz";
import { exportMembersCsv } from "@/lib/members/csv-export";

export const dynamic = "force-dynamic";

// Admin only (members.read is none for learners). Flag-off, unknown tenant and denials come from the guard.
export const GET = withAuthz("members.read", tenantResource, async ({ tx }) =>
  exportMembersCsv(tx),
);
