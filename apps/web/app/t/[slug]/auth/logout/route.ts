import { authTenant, logoutDeps } from "@/lib/identity/route-deps";
import { handleLogout } from "@/lib/identity/login-link";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const t = await authTenant(req);
  if (t instanceof Response) return t;
  return handleLogout(req, t.slug, logoutDeps());
}
