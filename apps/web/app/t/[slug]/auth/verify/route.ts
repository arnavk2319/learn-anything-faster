import { authTenant, verifyDeps } from "@/lib/identity/route-deps";
import { handleVerify } from "@/lib/identity/login-link";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  const t = await authTenant(req);
  if (t instanceof Response) return t;
  return handleVerify(req, t, verifyDeps());
}
