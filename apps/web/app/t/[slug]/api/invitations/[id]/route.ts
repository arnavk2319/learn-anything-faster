import { tenantResource, withAuthz, type AuthzCtx } from "@/lib/authz";
import { inviteDeps } from "@/lib/identity/invite-deps";
import { revokeInvitation } from "@/lib/identity/invitations";

export const dynamic = "force-dynamic";

export const DELETE = withAuthz("members.invite", tenantResource, async (c) =>
  revokeInvitation(c as AuthzCtx<{ id: string }>, inviteDeps().report),
);
