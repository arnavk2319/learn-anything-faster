import { eq } from "drizzle-orm";
import { LearnerHome } from "@/components/learner/LearnerHome";
import { PausedNotice } from "@/components/learner/PausedNotice";
import { organisations } from "@/db/schema";
import { tenantResource, withAuthzPage } from "@/lib/authz";
import { loadLearnerPaths } from "@/lib/learner/home";
import { isPausedMember } from "@/lib/learner/paused";

export const metadata = { title: "Your learning paths", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// Both roles may view it: paths.read_assigned is tenant-wide for learners and admins. Admins get an extra link.
// A deactivated member with a leftover session sees the static paused page (the `before` hook runs ahead of the
// session provider, which would otherwise erase that session and redirect to login).
export default withAuthzPage(
  "paths.read_assigned",
  tenantResource,
  async ({ tx, params, session }) => {
    const org = (await tx.from(organisations).where(eq(organisations.id, tx.tenantId))).at(0);
    const paths = await loadLearnerPaths(tx, session.membershipId);
    return (
      <LearnerHome
        slug={params.slug}
        orgName={org?.name ?? ""}
        isAdmin={session.role === "tenant_admin"}
        paths={paths}
      />
    );
  },
  {
    before: async ({ slug, tenantId, cookieHeader }) =>
      (await isPausedMember(slug, tenantId, cookieHeader)) ? <PausedNotice /> : undefined,
  },
);
