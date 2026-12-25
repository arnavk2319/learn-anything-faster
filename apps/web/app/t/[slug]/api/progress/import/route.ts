import { withAuthz } from "@/lib/authz";
import { progressDeps } from "@/lib/progress/deps";
import { ownProgress, progressImport } from "@/lib/progress/handler";

export const dynamic = "force-dynamic";

export const POST = withAuthz("progress.update", ownProgress, async (c) =>
  progressImport(c, progressDeps()),
);
