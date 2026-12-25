// Production wiring for the path-assignment routes (T-147): Sentry (tags only), catalog lookup, fail-closed limiter.
// Both DB helpers run on the guard's own transaction (the raw handle), so a request needs no second pool connection.
import * as Sentry from "@sentry/nextjs";
import { inArray } from "drizzle-orm";
import { roles, roleTopics } from "../../db/schema";
import { createDbLimiter } from "../forms/rate-limit-db";
import { CHANGES_PER_ADMIN_PER_HOUR, type PathDeps, type RoleFact } from "./handler";

const HOUR_MS = 60 * 60 * 1000;

export const pathDeps = (): PathDeps => ({
  roles: async (ids, tx) => {
    // tenant-raw: roles and role_topics are global catalog tables (no tenant key); read on the guard's transaction
    const rows = await tx.raw
      .select({ id: roles.id, name: roles.name, status: roles.status })
      .from(roles)
      .where(inArray(roles.id, ids));
    // tenant-raw: global catalog table, same transaction
    const reqs = await tx.raw
      .select({ roleId: roleTopics.roleId, kind: roleTopics.kind })
      .from(roleTopics)
      .where(inArray(roleTopics.roleId, ids));
    const counts = new Map<string, number>();
    for (const r of reqs)
      if (r.kind === "requires") counts.set(r.roleId, (counts.get(r.roleId) ?? 0) + 1);
    return new Map<string, RoleFact>(
      rows.map((r) => [r.id, { ...r, requiresCount: counts.get(r.id) ?? 0 }]),
    );
  },
  limit: async (membershipId, tx) => {
    const onError = () =>
      Sentry.captureException(new Error("paths limiter store error"), {
        tags: { rate_limiter: "store_error", route: "paths" },
      });
    try {
      // tenant-raw: rate_limits is a global table; counted on the guard's transaction
      return await createDbLimiter(tx.raw, CHANGES_PER_ADMIN_PER_HOUR, HOUR_MS, {
        onError,
        failClosed: true,
      })(`paths:${membershipId}`);
    } catch {
      onError();
      return false;
    }
  },
  report: () => undefined,
});
