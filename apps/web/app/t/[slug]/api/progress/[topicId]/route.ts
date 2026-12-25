import { handlePut } from "@/lib/progress/handler";
import { progressDeps } from "@/lib/progress/deps";

export const dynamic = "force-dynamic";

export async function PUT(
  req: Request,
  ctx: { params: Promise<{ slug: string; topicId: string }> },
): Promise<Response> {
  const { topicId } = await ctx.params;
  return handlePut(req, topicId, progressDeps());
}
