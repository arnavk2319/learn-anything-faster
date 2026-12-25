import { withAuthz } from "@/lib/authz";
import { ownProgress, progressGet } from "@/lib/progress/handler";

export const dynamic = "force-dynamic";

export const GET = withAuthz("progress.read", ownProgress, async (c) => progressGet(c));
