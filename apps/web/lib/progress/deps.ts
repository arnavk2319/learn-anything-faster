// Production wiring for the progress routes (T-146): flag, Sentry (tags only), session provider, limiter, catalog.
// Kept out of handler.ts so tests never import Sentry or Next.
import * as Sentry from "@sentry/nextjs";
import { inArray } from "drizzle-orm";
import { topics } from "../../db/schema";
import { b2bEnabled } from "../b2b/flag";
import { sharedDb } from "../db";
import { createDbLimiter } from "../forms/rate-limit-db";
import { createSessionProvider } from "../identity/session-provider";
import { IMPORT_LIMIT_PER_HOUR, PUT_LIMIT_PER_HOUR, type ProgressDeps } from "./handler";

const HOUR_MS = 60 * 60 * 1000;

export const progressDeps = (): ProgressDeps => ({
  enabled: () => b2bEnabled(),
  now: () => new Date(),
  appOrigin: process.env.APP_ORIGIN?.trim() || undefined,
  sessions: () => createSessionProvider(),
  knownTopics: async (ids) => {
    if (ids.length === 0) return [];
    const db = await sharedDb();
    const rows = await db.select({ id: topics.id }).from(topics).where(inArray(topics.id, ids));
    return rows.map((r) => r.id);
  },
  // Fail-open: progress is low risk (design 7). Key is hashed inside the limiter.
  limit: async (kind, membershipId) => {
    const limit = kind === "put" ? PUT_LIMIT_PER_HOUR : IMPORT_LIMIT_PER_HOUR;
    try {
      return await createDbLimiter(await sharedDb(), limit, HOUR_MS, {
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
