import { withAuthz } from "@/lib/authz";
import { progressDeps } from "@/lib/progress/deps";
import { ownProgress, progressPut } from "@/lib/progress/handler";

export const dynamic = "force-dynamic";

export const PUT = withAuthz("progress.update", ownProgress, async (c) =>
  progressPut(c, progressDeps()),
);
