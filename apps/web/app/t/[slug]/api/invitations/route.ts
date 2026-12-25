import { tenantResource, withAuthz } from "@/lib/authz";
import { inviteDeps } from "@/lib/identity/invite-deps";
import { createInvitation, listInvitations } from "@/lib/identity/invitations";

export const dynamic = "force-dynamic";

export const POST = withAuthz("members.invite", tenantResource, async (c) =>
  createInvitation(c, inviteDeps()),
);
export const GET = withAuthz("members.invite", tenantResource, async (c) =>
  listInvitations(c, new Date()),
);
