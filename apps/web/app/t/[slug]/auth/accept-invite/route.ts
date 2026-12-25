import { acceptDeps } from "@/lib/identity/invite-deps";
import { handleAccept } from "@/lib/identity/invitations";
import { authTenant } from "@/lib/identity/route-deps";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const t = await authTenant(req);
  if (t instanceof Response) return t;
  return handleAccept(req, t, acceptDeps());
}
