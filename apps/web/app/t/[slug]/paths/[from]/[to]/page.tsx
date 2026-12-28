import { notFound } from "next/navigation";
import { PathDetail } from "@/components/learner/PathDetail";
import { PausedNotice } from "@/components/learner/PausedNotice";
import { TenantBar } from "@/components/tenant/TenantBar";
import { withAuthzPage } from "@/lib/authz";
import { isPausedMember } from "@/lib/learner/paused";
import { assignedPairResource, loadPathDetail } from "@/lib/learner/path-detail";

export const metadata = { title: "Learning path", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// Only a pair currently assigned to this tenant (and still curated) resolves; everything else is a 404 from the
// resolver, so the page cannot browse the catalog or probe other tenants' assignments. Paused members see the
// static paused page via `before`, exactly like the home page.
export default withAuthzPage(
  "paths.read_assigned",
  assignedPairResource,
  async ({ tx, params, session }) => {
    const detail = await loadPathDetail(tx, session.membershipId, params.from, params.to);
    if (!detail) notFound();
    return (
      <>
        <TenantBar tenantId={tx.tenantId} />
        <PathDetail
          slug={params.slug}
          isAdmin={session.role === "tenant_admin"}
          from={params.from}
          to={params.to}
          detail={detail}
        />
      </>
    );
  },
  {
    before: async ({ slug, tenantId, cookieHeader }) =>
      (await isPausedMember(slug, tenantId, cookieHeader)) ? <PausedNotice /> : undefined,
  },
);
