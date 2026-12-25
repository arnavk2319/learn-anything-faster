import { handleImport } from "@/lib/progress/handler";
import { progressDeps } from "@/lib/progress/deps";

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  return handleImport(req, progressDeps());
}
