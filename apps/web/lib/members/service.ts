// Member deactivate / reactivate (T-152 design 6.2). Run inside the T-135 guard's tenant transaction. Self-targeting
// is denied by authorize() (SELF_FORBIDDEN) before these run; the last-admin rule is kept as a second defence.
import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { memberships } from "../../db/schema";
import type { AuthzCtx, Resolver } from "../authz/guard";
import { rowsOf } from "../db/identity-exec";
import { deleteUnusedLoginTokens } from "../db/identity-login-tokens";
import type { CheckInviteAllowed } from "../identity/invite-limits";
import { revokeAllForMembership } from "../identity/sessions";
import { empty, json, tooMany } from "../tenant/route-http";
import type { TenantTx } from "../db";
import { MemberIdSchema, MemberStateResponseSchema } from "./schemas";

export const MEMBER_CHANGES_PER_ADMIN_PER_HOUR = 60;
export const MEMBER_WINDOW_SECONDS = 3600;

export interface MemberDeps {
  limit: (membershipId: string, tx: TenantTx) => Promise<boolean>;
  checkAllowed: CheckInviteAllowed;
  report: (tag: string) => void;
}

/**
 * Resolver for `[id]` routes: the target membership in this tenant, passed as ownerMembershipId so the policy can
 * deny self-targeting. A malformed id resolves to a placeholder owner (the handler answers 400); an unknown or
 * other-tenant id is null (404, identical for both).
 */
export const memberResolver: Resolver<{ id?: unknown }> = async ({ tx, params, tenantId }) => {
  const id = MemberIdSchema.safeParse(params?.id);
  // A placeholder owner keeps the policy from answering "missing_owner" (404): the handler returns the 400.
  if (!id.success) return { tenantId, ownerMembershipId: "invalid-id" };
  const row = (await tx.from(memberships).where(eq(memberships.id, id.data)))[0];
  return row ? { tenantId, ownerMembershipId: row.id } : null;
};

type Ctx = AuthzCtx<{ id?: unknown }>;

export async function deactivateMember(c: Ctx, deps: MemberDeps): Promise<Response> {
  const id = MemberIdSchema.safeParse(c.params?.id);
  if (!id.success) return json(400, { error: "invalid_id" });
  const { tx } = c;
  if (!(await deps.limit(c.session.membershipId, tx))) {
    deps.report("member_limited");
    return tooMany(MEMBER_WINDOW_SECONDS);
  }
  // Serialise admin changes: two admins deactivating each other queue here; the second re-checks after the first commits.
  // tenant-raw: lock the active admin rows to close the last-admin race (RLS applies; ordered to avoid deadlock)
  const raw = tx.raw;
  const locked = rowsOf(
    await raw.execute(sql`SELECT id FROM memberships
      WHERE tenant_id = ${tx.tenantId}::uuid AND role = 'tenant_admin' AND status = 'active'
      ORDER BY id FOR UPDATE`),
  ).map((r) => String(r.id));
  if (!locked.includes(c.session.membershipId)) return empty(401); // caller was deactivated while we waited
  const target = (await tx.from(memberships).where(eq(memberships.id, id.data)))[0];
  if (!target) return empty(404);
  if (target.status === "deactivated") {
    return json(200, MemberStateResponseSchema.parse({ id: target.id, status: "deactivated" }));
  }
  if (target.role === "tenant_admin" && target.status === "active") {
    if (locked.filter((l) => l !== target.id).length < 1) return json(409, { error: "last_admin" });
  }
  await tx
    .update(memberships)
    .set({ status: "deactivated", deactivatedAt: new Date() })
    .where(eq(memberships.id, target.id));
  // tenant-raw: sessions and login_tokens are identity class; revoked in the same transaction as the status change
  await revokeAllForMembership(tx.raw, target.id);
  // tenant-raw: same transaction, pending sign-in links of this membership
  await deleteUnusedLoginTokens(tx.raw, target.id);
  deps.report("member_deactivated");
  return json(200, MemberStateResponseSchema.parse({ id: target.id, status: "deactivated" }));
}

export async function reactivateMember(c: Ctx, deps: MemberDeps): Promise<Response> {
  const id = MemberIdSchema.safeParse(c.params?.id);
  if (!id.success) return json(400, { error: "invalid_id" });
  const { tx } = c;
  if (!(await deps.limit(c.session.membershipId, tx))) {
    deps.report("member_limited");
    return tooMany(MEMBER_WINDOW_SECONDS);
  }
  const target = (await tx.from(memberships).where(eq(memberships.id, id.data)))[0];
  if (!target) return empty(404);
  if (target.status !== "deactivated") return json(409, { error: "not_deactivated" });
  const allowed = await deps.checkAllowed({ tenantId: tx.tenantId, pendingCount: 0 });
  if (!allowed.ok) return json(409, { error: "limit_reached" });
  const rows = await tx
    .update(memberships)
    .set({ status: "active", deactivatedAt: null })
    .where(and(eq(memberships.id, target.id), eq(memberships.status, "deactivated"))!);
  if (rows.length === 0) return json(409, { error: "not_deactivated" });
  deps.report("member_reactivated");
  return json(200, MemberStateResponseSchema.parse({ id: target.id, status: "active" }));
}
