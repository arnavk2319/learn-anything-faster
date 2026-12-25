// Company invitations (T-134 design s4). Admin handlers run inside the T-135 guard (`withAuthz("members.invite", ...)`),
// so the session, origin, role and tenant checks have already passed. The accept handler is public: the emailed
// single-use token is the credential. Nothing here logs: outcomes go to `deps.report` as a tag only, never an email,
// token, cookie or IP. Token and session code is T-133's (called, not copied).
import { and, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { invitations, memberships, organisations } from "../../db/schema";
import type { AuthzCtx } from "../authz/guard";
import { parseTenantId, withTenant, type TenantTx } from "../db";
import { rowsOf } from "../db/identity-exec";
import { cookieName, readCookie, serializeSessionCookie } from "./cookie";
import {
  INVITE_TTL_MS,
  LIST_LIMIT,
  PENDING_CAP,
  PRUNE_AFTER_MS,
  PRUNE_BATCH,
} from "./invite-config";
import type { CheckInviteAllowed } from "./invite-limits";
import { buildInviteMail } from "./invite-mail";
import {
  AcceptInviteBodySchema,
  CreateInviteBodySchema,
  InvitationIdSchema,
  InvitationListItemSchema,
  type InvitationListItem,
} from "./invite-schemas";
import { parseSlugFromPath } from "../tenant/resolve";
import { sameAppOrigin, type Limiter } from "./login-link";
import type { SessionRole } from "./lifetimes";
import { createSession } from "./sessions";
import { generateToken, hashToken } from "./tokens";

export interface InviteDeps {
  now(): Date;
  /** Env APP_ORIGIN. Never the Host header. */
  appOrigin: string | undefined;
  /** Fail-closed counters: false = over the limit or the store failed. Keys are hashed by the limiter. */
  limit(kind: "admin" | "tenant" | "email", key: string): Promise<boolean>;
  checkAllowed: CheckInviteAllowed;
  mailer: { send(m: { to: string[]; subject: string; text: string }): Promise<unknown> };
  /** Runs after the response, hence after the guard's transaction committed (a rolled-back row never mails). */
  after(fn: () => Promise<void>): void;
  /** Outcome or error class tag only. */
  report(tag: string, errorClass?: string): void;
}

export interface AcceptDeps {
  now(): Date;
  appOrigin: string | undefined;
  clientIp(h: Headers): string;
  limitIp: Limiter;
  revokeByHash(hash: string): Promise<void>;
  report(tag: string, errorClass?: string): void;
  dev?: boolean;
  /** Test seam: replaces the T-133 session creation to prove the whole accept rolls back on failure. */
  createSession?: typeof createSession;
}

const MAX_BODY_BYTES = 2048;
const NO_STORE = { "cache-control": "no-store" };
const json = (status: number, body: Record<string, unknown>, extra?: Record<string, string>) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
const empty = (status: number) => new Response(null, { status, headers: NO_STORE });
/** Byte-identical for every create outcome that must not leak membership. */
const accepted = () => json(202, { ok: true });
const invalidOrExpired = () => json(400, { error: "invalid_or_expired" });
const errClass = (e: unknown) => (e instanceof Error ? e.name : "UnknownError");

async function readBody(
  req: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return { ok: false, res: empty(415) };
  try {
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES)
      return { ok: false, res: json(400, { error: "invalid_request" }) };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: json(400, { error: "invalid_request" }) };
  }
}

// ---------- admin: create / resend ----------

export async function createInvitation(c: AuthzCtx<unknown>, deps: InviteDeps): Promise<Response> {
  const { tx, tenantId, session } = c;
  const b = await readBody(c.req);
  if (!b.ok) return b.res;
  const parsed = CreateInviteBodySchema.safeParse(b.body);
  if (!parsed.success) return json(400, { error: "invalid_request" });
  const { email, role } = parsed.data;

  // All three counters move for every valid request, whether or not the address has an account.
  const oks = [
    await deps.limit("admin", `invite:admin:${tenantId}:${session.userId}`),
    await deps.limit("tenant", `invite:tenant:${tenantId}`),
    await deps.limit("email", `invite:email:${tenantId}:${email}`),
  ];
  if (!oks.every(Boolean)) {
    deps.report("invite_limited");
    return json(429, { error: "rate_limited" }, { "retry-after": "3600" });
  }

  const now = deps.now();
  const pending = await tx
    .from(invitations)
    .where(and(isNull(invitations.usedAt), gt(invitations.expiresAt, now))!);
  const allowed = await deps.checkAllowed({ tenantId, pendingCount: pending.length });
  if (!allowed.ok || pending.length >= PENDING_CAP) {
    deps.report("invite_limit_reached");
    return json(409, { error: "limit_reached" });
  }

  // An already-active member is not invited again; the answer stays identical.
  // tenant-raw: users is identity class; joined to this tenant's memberships in the guard's transaction
  const active = rowsOf(
    // tenant-raw: users is identity class (see above); same transaction
    await tx.raw.execute(sql`
    SELECT 1 FROM users u JOIN memberships m ON m.user_id = u.id
    WHERE u.email = ${email} AND m.tenant_id = ${tenantId}::uuid AND m.status = 'active' LIMIT 1`),
  );
  if (active.length === 0) {
    const { token, hash } = generateToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
    // tenant-raw: ON CONFLICT upsert on the partial unique index (resend replaces); tenant_id set explicitly, RLS WITH CHECK applies
    await tx.raw.execute(sql`
      INSERT INTO invitations (tenant_id, email, role, invited_by, token_hash, expires_at, created_at)
      VALUES (${tenantId}::uuid, ${email}, ${role}::membership_role, ${session.userId}::uuid, ${hash},
        ${expiresAt}::timestamptz, ${now}::timestamptz)
      ON CONFLICT (tenant_id, email) WHERE used_at IS NULL DO UPDATE SET
        token_hash = excluded.token_hash, role = excluded.role, invited_by = excluded.invited_by,
        expires_at = excluded.expires_at, created_at = excluded.created_at`);
    // tenant-raw: bounded housekeeping of this tenant's old used or expired invitations
    await tx.raw.execute(sql`
      DELETE FROM invitations WHERE ctid IN (
        SELECT ctid FROM invitations
        WHERE tenant_id = ${tenantId}::uuid
          AND (used_at < ${new Date(now.getTime() - PRUNE_AFTER_MS)}::timestamptz
            OR expires_at < ${new Date(now.getTime() - PRUNE_AFTER_MS)}::timestamptz)
        LIMIT ${PRUNE_BATCH})`);
    const [org] = await tx.from(organisations);
    if (deps.appOrigin) {
      const mail = buildInviteMail({
        orgName: org?.name ?? "",
        slug: parseSlugFromPath(new URL(c.req.url).pathname) ?? "",
        token,
        origin: deps.appOrigin,
      });
      deps.after(async () => {
        try {
          await deps.mailer.send({ to: [email], ...mail });
        } catch (e) {
          deps.report("invite_mail_failed", errClass(e));
        }
      });
    }
    deps.report("invite_created");
  }
  return accepted();
}

// ---------- admin: list / revoke ----------

export async function listInvitations(c: AuthzCtx<unknown>, now: Date): Promise<Response> {
  const rows = (await c.tx.from(invitations).where(isNull(invitations.usedAt)))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, LIST_LIMIT);
  const items: InvitationListItem[] = rows.map((r) =>
    InvitationListItemSchema.parse({
      id: r.id,
      email: r.email,
      role: r.role,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      state: r.expiresAt.getTime() <= now.getTime() ? "expired" : "pending",
    }),
  );
  return json(200, { invitations: items });
}

export async function revokeInvitation(
  c: AuthzCtx<{ id: string }>,
  report: (tag: string) => void,
): Promise<Response> {
  const id = InvitationIdSchema.safeParse(c.params.id);
  if (!id.success) return json(400, { error: "invalid_request" });
  await c.tx
    .delete(invitations)
    .where(and(eq(invitations.id, id.data), isNull(invitations.usedAt))!);
  report("invite_revoked");
  // Same answer whether or not a row matched (no id oracle); another tenant's id matches nothing.
  return empty(204);
}

// ---------- public: accept ----------

export type AcceptResult = {
  membershipId: string;
  userId: string;
  token: string;
  expiresAt: Date;
} | null;

/** One transaction: claim, user, membership, session. Any throw rolls everything back (the token is not burned). */
export async function acceptInvitationTx(
  tenantId: string,
  tokenHash: string,
  now: Date,
  make: typeof createSession = createSession,
): Promise<AcceptResult> {
  return withTenant(parseTenantId(tenantId), async (tx: TenantTx) => {
    const claimed = await tx
      .update(invitations)
      .set({ usedAt: now })
      .where(
        and(
          eq(invitations.tokenHash, tokenHash),
          isNull(invitations.usedAt),
          gt(invitations.expiresAt, now),
        )!,
      );
    const inv = claimed[0];
    if (!inv) return null;
    // tenant-raw: users is identity class, written in the same transaction as the claim
    await tx.raw.execute(
      sql`INSERT INTO users (email) VALUES (${inv.email}) ON CONFLICT (email) DO NOTHING`,
    );
    // tenant-raw: same transaction, read back the user id
    const u = rowsOf(await tx.raw.execute(sql`SELECT id FROM users WHERE email = ${inv.email}`))[0];
    const userId = String(u?.id ?? "");
    // New membership, or re-admission of an invited or deactivated one. An active member is left untouched.
    await tx.upsert(
      memberships,
      { tenantId, userId, role: inv.role, status: "active" },
      {
        target: [memberships.tenantId, memberships.userId],
        set: { status: "active", deactivatedAt: null, role: inv.role },
        setWhere: ne(memberships.status, "active"),
      },
    );
    const [m] = await tx.from(memberships).where(eq(memberships.userId, userId));
    if (!m) throw new Error("membership missing after upsert");
    // tenant-raw: sessions is identity class, written in the same transaction as the claim
    const s = await make(tx.raw, {
      tenantId,
      membershipId: m.id,
      userId,
      role: m.role as SessionRole,
      now,
    });
    return { membershipId: m.id, userId, token: s.token, expiresAt: s.expiresAt };
  });
}

export async function handleAccept(
  req: Request,
  tenant: { tenantId: string; slug: string },
  deps: AcceptDeps,
): Promise<Response> {
  if (!sameAppOrigin(req, deps.appOrigin)) return empty(403);
  const body = await readBody(req);
  if (!body.ok) return body.res;
  const parsed = AcceptInviteBodySchema.safeParse(body.body);
  if (!parsed.success) return invalidOrExpired();
  if (!(await deps.limitIp(`invite-accept:ip:${deps.clientIp(req.headers)}`))) {
    deps.report("invite_accept_limited");
    return invalidOrExpired();
  }
  const now = deps.now();
  try {
    const hit = await acceptInvitationTx(
      tenant.tenantId,
      hashToken(parsed.data.token),
      now,
      deps.createSession,
    );
    if (!hit) {
      deps.report("invite_accept_failed");
      return invalidOrExpired();
    }
    // A pre-existing cookie for this tenant is deleted (no fixation; the new token is always fresh).
    const old = readCookie(req.headers.get("cookie"), cookieName(tenant.slug, deps.dev));
    if (old) await deps.revokeByHash(hashToken(old));
    deps.report("invite_accepted");
    return json(
      200,
      { ok: true, next: `/t/${tenant.slug}` },
      {
        "set-cookie": serializeSessionCookie(tenant.slug, hit.token, hit.expiresAt, {
          dev: deps.dev,
          now,
        }),
      },
    );
  } catch (e) {
    deps.report("invite_accept_error", errClass(e));
    return invalidOrExpired();
  }
}
