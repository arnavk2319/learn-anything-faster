// Production wiring for the /t/[slug]/auth/* routes: Sentry (tags only), Next `after`, adapters, limiters.
// Kept out of the handlers so unit and integration tests never import Sentry or Next.
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { getAdapters } from "../adapters";
import { b2bEnabled } from "../b2b/flag";
import { clientIp } from "../forms/client-ip";
import { createDbLimiter } from "../forms/rate-limit-db";
import { sharedDb } from "../roadmap/db";
import { parseSlugFromPath, resolveTenant } from "../tenant/resolve";
import {
  dbLinkStore,
  dbVerifyOps,
  type AuthDeps,
  type Limiter,
  type LogoutDeps,
  type RequestDeps,
  type VerifyDeps,
} from "./login-link";
import {
  LINK_LIMIT_PER_EMAIL,
  LINK_LIMIT_PER_IP,
  LINK_LIMIT_WINDOW_MS,
  VERIFY_LIMIT_PER_IP,
} from "./lifetimes";

// Outcome class and error class only: never the request, body, email, token, cookie or IP.
function report(tag: string, errorClass?: string): void {
  const level = tag.endsWith("_error") || tag === "mail_failed" ? "error" : "info";
  if (level === "error") {
    Sentry.captureException(new Error(`auth ${errorClass ?? tag}`), { tags: { auth: tag } });
  }
}

const base = (): AuthDeps => ({
  now: () => new Date(),
  appOrigin: process.env.APP_ORIGIN?.trim() || undefined,
  clientIp,
  report,
});

/** Fixed-window DB limiter that FAILS CLOSED on store errors (a DB fault must not allow mail bombing). */
const limiter =
  (limit: number): Limiter =>
  async (key) => {
    const onError = () =>
      Sentry.captureException(new Error("auth limiter store error"), {
        tags: { rate_limiter: "store_error", route: "auth" },
      });
    try {
      return await createDbLimiter(await sharedDb(), limit, LINK_LIMIT_WINDOW_MS, {
        onError,
        failClosed: true,
      })(key);
    } catch {
      onError();
      return false;
    }
  };

export const requestDeps = (): RequestDeps => ({
  ...base(),
  limitEmail: limiter(LINK_LIMIT_PER_EMAIL),
  limitIp: limiter(LINK_LIMIT_PER_IP),
  store: dbLinkStore,
  mailer: getAdapters().mailer,
  after: (fn) => after(fn),
});
export const verifyDeps = (): VerifyDeps => ({
  ...base(),
  limitIp: limiter(VERIFY_LIMIT_PER_IP),
  ...dbVerifyOps,
});
export const logoutDeps = (): LogoutDeps => ({ ...base(), ...dbVerifyOps });

/** Shared route preamble: flag, slug, tenant. A Response means stop (404). */
export async function authTenant(
  req: Request,
): Promise<{ tenantId: string; slug: string } | Response> {
  const notFound = () => new Response(null, { status: 404 });
  if (!b2bEnabled()) return notFound();
  const slug = parseSlugFromPath(new URL(req.url).pathname);
  if (!slug) return notFound();
  const r = await resolveTenant(slug);
  return r.ok ? { tenantId: r.tenantId, slug } : notFound();
}
