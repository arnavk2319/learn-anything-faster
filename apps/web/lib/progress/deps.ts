// Production wiring for the progress handlers (T-146): Sentry (tags only), catalog lookup, limiter.
// Both DB helpers run on the guard's own transaction (the raw handle), so a request never needs a second pool connection.
import * as Sentry from "@sentry/nextjs";
import { inArray } from "drizzle-orm";
import { topics } from "../../db/schema";
import { createDbLimiter } from "../forms/rate-limit-db";
import { IMPORT_LIMIT_PER_HOUR, PUT_LIMIT_PER_HOUR, type ProgressDeps } from "./handler";

const HOUR_MS = 60 * 60 * 1000;

export const progressDeps = (): ProgressDeps => ({
  now: () => new Date(),
  knownTopics: async (ids, tx) => {
    if (ids.length === 0) return [];
    // tenant-raw: topics is a global catalog table (no tenant key); read on the guard's transaction
    const rows = await tx.raw.select({ id: topics.id }).from(topics).where(inArray(topics.id, ids));
    return rows.map((r) => r.id);
  },
  // Fail-open: progress is low risk (design 7). Key is hashed inside the limiter.
  limit: async (kind, membershipId, tx) => {
    const limit = kind === "put" ? PUT_LIMIT_PER_HOUR : IMPORT_LIMIT_PER_HOUR;
    try {
      // tenant-raw: rate_limits is a global table; counted on the guard's transaction
      return await createDbLimiter(tx.raw, limit, HOUR_MS, {
        onError: () =>
          Sentry.captureException(new Error("progress limiter store error"), {
            tags: { rate_limiter: "store_error", route: "progress" },
          }),
      })(`progress:${kind}:${membershipId}`);
    } catch {
      return true;
    }
  },
  report: (tag, errorClass) => {
    if (tag.endsWith("_error"))
      Sentry.captureException(new Error(`progress ${errorClass ?? tag}`), {
        tags: { progress: tag },
      });
  },
});
