import { handleGet } from "@/lib/progress/handler";
import { progressDeps } from "@/lib/progress/deps";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  return handleGet(req, progressDeps());
}
