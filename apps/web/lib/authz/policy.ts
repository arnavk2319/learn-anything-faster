// Authorization policy: a typed data table, deny by default (T-135 design s2-3, ADR-0023).
// Pure: no DB access, no I/O. Role is the session's role (read from memberships per request), never a request value.
import type { TenantId } from "../db";
import type { AuthedSession } from "../tenant/session-port";

export const ROLES = ["learner", "tenant_admin", "platform_admin"] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  "branding.read",
  "branding.update",
  "export.csv",
  "members.change_role",
  "members.deactivate",
  "members.invite",
  "members.read",
  "members.read_email",
  "members.reactivate",
  "paths.assign",
  "paths.read_assigned",
  "profile.read",
  "profile.update",
  "progress.read",
  "progress.update",
] as const;
export type Action = (typeof ACTIONS)[number];

/** self: the resource's owner membership is the caller's own. tenant: any resource of the caller's tenant. */
export type Scope = "none" | "self" | "tenant";

// platform_admin is deny on every tenant row; it can never come from a membership (ADR-0023 s7).
const P = (learner: Scope, tenant_admin: Scope): Record<Role, Scope> => ({
  learner,
  tenant_admin,
  platform_admin: "none",
});

// `satisfies` makes the table compile-time exhaustive over Action and Role.
export const PERMISSIONS = {
  "branding.read": P("tenant", "tenant"),
  "branding.update": P("none", "tenant"),
  "export.csv": P("none", "tenant"),
  "members.change_role": P("none", "tenant"),
  "members.deactivate": P("none", "tenant"),
  "members.invite": P("none", "tenant"),
  "members.read": P("none", "tenant"),
  "members.read_email": P("none", "tenant"),
  "members.reactivate": P("none", "tenant"),
  "paths.assign": P("none", "tenant"),
  "paths.read_assigned": P("tenant", "tenant"),
  "profile.read": P("self", "self"),
  "profile.update": P("self", "self"),
  "progress.read": P("self", "tenant"),
  "progress.update": P("self", "self"),
} satisfies Record<Action, Record<Role, Scope>>;

/** An admin cannot target their own membership with these (last-admin lockout needs a second admin). */
export const SELF_FORBIDDEN: ReadonlySet<Action> = new Set<Action>([
  "members.change_role",
  "members.deactivate",
]);

/** What the caller knows about the target. ownerMembershipId is needed for self scope and SELF_FORBIDDEN actions. */
export interface ResourceRef {
  tenantId: TenantId;
  ownerMembershipId?: string;
}

export type DenyReason =
  | "no_session"
  | "tenant_mismatch"
  | "unknown_role"
  | "unknown_action"
  | "role_denied"
  | "not_owner"
  | "missing_owner"
  | "self_forbidden";
export type Decision =
  { allow: true; scope: Exclude<Scope, "none"> } | { allow: false; reason: DenyReason };

const deny = (reason: DenyReason): Decision => ({ allow: false, reason });
const has = (o: object, k: unknown): k is string => typeof k === "string" && Object.hasOwn(o, k);

function scopeOf(role: unknown, action: unknown): Scope | "unknown_role" | "unknown_action" {
  if (!has(PERMISSIONS, action)) return "unknown_action";
  const row = (PERMISSIONS as Record<string, Record<string, Scope>>)[action]!;
  if (!has(row, role)) return "unknown_role";
  return row[role]!;
}

/** Coarse pre-check: does this role have any scope for the action. Unknown anything is false. */
export function canEver(role: unknown, action: unknown): boolean {
  const s = scopeOf(role, action);
  return s === "self" || s === "tenant";
}

/** Never throws: every failure is a deny. */
export function authorize(
  session: AuthedSession | null,
  action: Action,
  resource: ResourceRef,
): Decision {
  try {
    if (!session) return deny("no_session");
    if (session.sessionTenantId !== resource.tenantId) return deny("tenant_mismatch");
    const scope = scopeOf(session.role, action);
    if (scope === "unknown_action") return deny("unknown_action");
    if (scope === "unknown_role") return deny("unknown_role");
    if (scope === "none") return deny("role_denied");
    const owner = resource.ownerMembershipId;
    if (scope === "self") {
      if (!owner) return deny("missing_owner");
      if (owner !== session.membershipId) return deny("not_owner");
    }
    if (SELF_FORBIDDEN.has(action)) {
      if (!owner) return deny("missing_owner");
      if (owner === session.membershipId) return deny("self_forbidden");
    }
    return { allow: true, scope };
  } catch {
    return deny("role_denied");
  }
}
