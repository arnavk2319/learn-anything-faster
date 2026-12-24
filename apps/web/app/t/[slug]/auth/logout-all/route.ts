import { authTenant, logoutDeps } from "@/lib/identity/route-deps";
import { handleLogoutAll } from "@/lib/identity/login-link";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const t = await authTenant(req);
  if (t instanceof Response) return t;
  return handleLogoutAll(req, t.slug, logoutDeps());
}
