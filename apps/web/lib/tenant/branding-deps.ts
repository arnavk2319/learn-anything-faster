// Production wiring for the branding route (T-152): Sentry tags only, fail-closed DB limiter on the guard's transaction.
import * as Sentry from "@sentry/nextjs";
import { createDbLimiter } from "../forms/rate-limit-db";
import {
  BRANDING_WINDOW_SECONDS,
  BRANDING_WRITES_PER_ADMIN_PER_HOUR,
  type BrandingDeps,
} from "./branding-handler";

export const brandingDeps = (): BrandingDeps => ({
  limit: async (membershipId, tx) => {
    const onError = () =>
      Sentry.captureException(new Error("branding limiter store error"), {
        tags: { rate_limiter: "store_error", route: "branding" },
      });
    try {
      // tenant-raw: rate_limits is a global table; counted on the guard's transaction
      const db = tx.raw; // tenant-raw: same handle
      return await createDbLimiter(
        db,
        BRANDING_WRITES_PER_ADMIN_PER_HOUR,
        BRANDING_WINDOW_SECONDS * 1000,
        { onError, failClosed: true },
      )(`branding:${membershipId}`);
    } catch {
      onError();
      return false;
    }
  },
  report: () => undefined,
});
