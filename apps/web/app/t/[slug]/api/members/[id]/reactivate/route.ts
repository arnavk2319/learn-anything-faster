import { withAuthz, type AuthzCtx } from "@/lib/authz";
import { memberDeps } from "@/lib/members/deps";
import { reactivateMember, memberResolver } from "@/lib/members/service";

export const dynamic = "force-dynamic";

export const POST = withAuthz("members.reactivate", memberResolver, async (c) =>
  reactivateMember(c as AuthzCtx<{ id?: unknown }>, memberDeps()),
);
