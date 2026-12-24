import { authTenant, requestDeps } from "@/lib/identity/route-deps";
import { handleRequestLink } from "@/lib/identity/login-link";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const t = await authTenant(req);
  if (t instanceof Response) return t;
  return handleRequestLink(req, t, requestDeps());
}
