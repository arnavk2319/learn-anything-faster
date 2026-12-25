// Production wiring for the invitation routes (T-134): Sentry (tags only), Next `after`, adapters, fail-closed limiters.
// Kept out of the handlers so unit and integration tests never import Sentry or Next.
import * as Sentry from "@sentry/nextjs";
import { after } from "next/server";
import { getAdapters } from "../adapters";
import { clientIp } from "../forms/client-ip";
import { createDbLimiter } from "../forms/rate-limit-db";
import { sharedDb } from "../roadmap/db";
import {
  ACCEPT_LIMIT_PER_IP_HOUR,
  CREATE_LIMIT_PER_ADMIN_HOUR,
  CREATE_LIMIT_PER_EMAIL_HOUR,
  CREATE_LIMIT_PER_TENANT_DAY,
  DAY_MS,
  HOUR_MS,
} from "./invite-config";
import { checkInviteAllowed } from "./invite-limits";
import type { AcceptDeps, InviteDeps } from "./invitations";
import { dbVerifyOps, type Limiter } from "./login-link";

// Outcome class and error class only: never the request, body, email, token, cookie or IP.
function report(tag: string, errorClass?: string): void {
  if (tag.endsWith("_error") || tag === "invite_mail_failed") {
    Sentry.captureException(new Error(`invite ${errorClass ?? tag}`), { tags: { invite: tag } });
  }
}

/** Fixed-window DB limiter on the shared pool that FAILS CLOSED on any store error (no mail bombing during a fault). */
const limiter =
  (limit: number, windowMs: number): Limiter =>
  async (key) => {
    const onError = () =>
      Sentry.captureException(new Error("invite limiter store error"), {
        tags: { rate_limiter: "store_error", route: "invite" },
      });
    try {
      return await createDbLimiter(await sharedDb(), limit, windowMs, {
        onError,
        failClosed: true,
      })(key);
    } catch {
      onError();
      return false;
    }
  };

export const inviteDeps = (): InviteDeps => {
  const admin = limiter(CREATE_LIMIT_PER_ADMIN_HOUR, HOUR_MS);
  const tenant = limiter(CREATE_LIMIT_PER_TENANT_DAY, DAY_MS);
  const email = limiter(CREATE_LIMIT_PER_EMAIL_HOUR, HOUR_MS);
  return {
    now: () => new Date(),
    appOrigin: process.env.APP_ORIGIN?.trim() || undefined,
    limit: async (kind, key) =>
      (kind === "admin" ? admin : kind === "tenant" ? tenant : email)(key),
    checkAllowed: checkInviteAllowed,
    mailer: getAdapters().mailer,
    after: (fn) => after(fn),
    report,
  };
};

export const acceptDeps = (): AcceptDeps => ({
  now: () => new Date(),
  appOrigin: process.env.APP_ORIGIN?.trim() || undefined,
  clientIp,
  limitIp: limiter(ACCEPT_LIMIT_PER_IP_HOUR, HOUR_MS),
  revokeByHash: dbVerifyOps.revokeByHash,
  report,
});
