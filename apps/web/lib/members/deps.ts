// Production wiring for the member routes (T-152): Sentry tags only, fail-closed limiter, default seat hook.
import * as Sentry from "@sentry/nextjs";
import { createDbLimiter } from "../forms/rate-limit-db";
import { checkInviteAllowed } from "../identity/invite-limits";
import {
  MEMBER_CHANGES_PER_ADMIN_PER_HOUR,
  MEMBER_WINDOW_SECONDS,
  type MemberDeps,
} from "./service";

export const memberDeps = (): MemberDeps => ({
  limit: async (membershipId, tx) => {
    const onError = () =>
      Sentry.captureException(new Error("members limiter store error"), {
        tags: { rate_limiter: "store_error", route: "members" },
      });
    try {
      // tenant-raw: rate_limits is a global table; counted on the guard's transaction
      const db = tx.raw; // tenant-raw: same handle
      return await createDbLimiter(
        db,
        MEMBER_CHANGES_PER_ADMIN_PER_HOUR,
        MEMBER_WINDOW_SECONDS * 1000,
        { onError, failClosed: true },
      )(`members:${membershipId}`);
    } catch {
      onError();
      return false;
    }
  },
  checkAllowed: checkInviteAllowed,
  report: () => undefined,
});
