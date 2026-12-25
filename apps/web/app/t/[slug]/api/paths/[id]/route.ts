import { tenantResource, withAuthz, type AuthzCtx } from "@/lib/authz";
import { pathDeps } from "@/lib/paths/deps";
import { unassignPath } from "@/lib/paths/handler";

export const dynamic = "force-dynamic";

export const DELETE = withAuthz("paths.assign", tenantResource, async (c) =>
  unassignPath(c as AuthzCtx<{ id?: unknown }>, pathDeps()),
);
