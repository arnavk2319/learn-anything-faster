import * as Sentry from "@sentry/nextjs";
import { getAdapters } from "@/lib/adapters";
import { b2bEnabled } from "@/lib/b2b/flag";
import { clientIp } from "@/lib/forms/client-ip";
import { RATE_LIMIT, RATE_WINDOW_MS } from "@/lib/forms/guard";
import { handlePilotRequest } from "@/lib/forms/pilot";
import { createDbLimiter } from "@/lib/forms/rate-limit-db";
import { sharedDb } from "@/lib/roadmap/db";
import { liveTransitionValues } from "@/lib/b2b/pilot-transitions";

export const dynamic = "force-dynamic";

// Tags and an error class only: never the request, body, email, company, note or IP.
const report = (stage: "parse" | "limit" | "send", cls: string) => {
  Sentry.captureException(new Error(`pilot-request ${cls}`), {
    tags: { route: "pilot-request", stage },
  });
};

export async function POST(req: Request): Promise<Response> {
  if (!b2bEnabled()) return new Response(null, { status: 404 });
  try {
    return await handlePilotRequest(req, {
      mailer: getAdapters().mailer,
      inbox: process.env.PILOT_REQUEST_INBOX?.trim() || undefined,
      allowedTransitions: async () => liveTransitionValues(await sharedDb()),
      limiter: async (key) => {
        // Same limiter and limits as the capture forms (ADR-0014); fails open on store errors.
        const onError = () =>
          Sentry.captureException(new Error("pilot-request limiter store error"), {
            tags: { rate_limiter: "store_error", route: "pilot-request", stage: "limit" },
          });
        try {
          return await createDbLimiter(await sharedDb(), RATE_LIMIT, RATE_WINDOW_MS, { onError })(
            key,
          );
        } catch {
          onError();
          return true;
        }
      },
      clientIp,
      report,
      windowMs: RATE_WINDOW_MS,
    });
  } catch (e) {
    report("send", e instanceof Error ? e.name : "UnknownError");
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
}
