// The real SessionProvider (T-133 design s4.4). Reads the per-slug cookie, validates the row, re-checks the
// membership under RLS, slides the idle expiry. Any failure is "no session" (null).
import { eq } from "drizzle-orm";
import { memberships } from "../../db/schema";
import { parseTenantId, withTenant } from "../db";
import { runtimeExec, type IdentityExec } from "../db/identity-exec";
import { deleteSessionRow } from "../db/identity-sessions";
import { parseSlugFromPath } from "../tenant/resolve";
import type { AuthedSession, SessionProvider } from "../tenant/session-port";
import { cookieName, readCookie } from "./cookie";
import { revokeAllForMembership, touchSession, validateSession } from "./sessions";
import { hashToken } from "./tokens";

export function createSessionProvider(
  opts: { now?: () => Date; exec?: () => Promise<IdentityExec>; dev?: boolean } = {},
): SessionProvider {
  const now = opts.now ?? (() => new Date());
  const getExec = opts.exec ?? runtimeExec;
  return {
    async get(req: Request): Promise<AuthedSession | null> {
      const slug = parseSlugFromPath(new URL(req.url).pathname);
      if (!slug) return null;
      const token = readCookie(req.headers.get("cookie"), cookieName(slug, opts.dev));
      if (!token) return null;
      const exec = await getExec();
      const at = now();
      const hash = hashToken(token);
      const row = await validateSession(exec, hash, at);
      if (!row) return null;
      const tenantId = parseTenantId(row.tenantId);
      const m = await withTenant(tenantId, async (tx) =>
        (await tx.from(memberships).where(eq(memberships.id, row.membershipId))).at(0),
      );
      if (!m || m.status !== "active" || m.userId !== row.userId) {
        await deleteSessionRow(exec, hash);
        await revokeAllForMembership(exec, row.membershipId);
        return null;
      }
      await touchSession(exec, row, m.role, at);
      return {
        userId: row.userId,
        tenantIds: [tenantId],
        sessionTenantId: tenantId,
        membershipId: row.membershipId,
        role: m.role,
      };
    },
  };
}
