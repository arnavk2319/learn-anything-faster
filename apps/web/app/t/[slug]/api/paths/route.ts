import { tenantResource, withAuthz } from "@/lib/authz";
import { pathDeps } from "@/lib/paths/deps";
import { assignPath, listAssigned } from "@/lib/paths/handler";

export const dynamic = "force-dynamic";

export const POST = withAuthz("paths.assign", tenantResource, async (c) =>
  assignPath(c, pathDeps()),
);
export const GET = withAuthz("paths.read_assigned", tenantResource, async (c) =>
  listAssigned(c, pathDeps()),
);
