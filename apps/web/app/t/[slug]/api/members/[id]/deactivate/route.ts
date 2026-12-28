import { withAuthz, type AuthzCtx } from "@/lib/authz";
import { memberDeps } from "@/lib/members/deps";
import { deactivateMember, memberResolver } from "@/lib/members/service";

export const dynamic = "force-dynamic";

export const POST = withAuthz("members.deactivate", memberResolver, async (c) =>
  deactivateMember(c as AuthzCtx<{ id?: unknown }>, memberDeps()),
);
