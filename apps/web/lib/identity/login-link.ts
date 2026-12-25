// Emailed single-use sign-in link (T-133 design s4). Handlers take injected deps (clock, limiters, store, mailer)
// so unit tests need no DB. Responses never reveal whether an address is registered. Nothing here logs: outcomes go
// to `deps.report` as a class tag only, never an email, token, cookie or IP.
import { and, eq } from "drizzle-orm";
import { memberships, organisations } from "../../db/schema";
import { parseTenantId, withTenant } from "../db";
import { runtimeExec } from "../db/identity-exec";
import { findUserIdByEmail } from "../db/identity";
import { selectSessionRow } from "../db/identity-sessions";
import {
  deleteUnusedLoginTokens,
  insertLoginTokenRow,
  redeemLoginTokenRow,
} from "../db/identity-login-tokens";
import { clearSessionCookie, cookieName, readCookie, serializeSessionCookie } from "./cookie";
import { LINK_TTL_MS, type SessionRole } from "./lifetimes";
import { buildSignInMail } from "./mail";
import { RequestLinkBodySchema, VerifyBodySchema } from "./schemas";
import { createSession, pruneExpired, revokeAllForUser, revokeSession } from "./sessions";
import { generateToken, hashToken } from "./tokens";

export interface AuthDeps {
  now(): Date;
  /** Env APP_ORIGIN. Never the Host header. */
  appOrigin: string | undefined;
  clientIp(h: Headers): string;
  /** Outcome or error class tag only. */
  report(tag: string, errorClass?: string): void;
  /** Cookie flavour; defaults to NODE_ENV-based. */
  dev?: boolean;
}

export type Limiter = (key: string) => boolean | Promise<boolean>;

export interface LinkStore {
  /** Active membership of this email in this tenant, plus the organisation name. Null for everything else. */
  findActiveMember(
    tenantId: string,
    email: string,
  ): Promise<{ membershipId: string; userId: string; orgName: string } | null>;
  /** Replaces older unused links for the membership, inserts the new one, prunes. */
  issueToken(i: {
    tenantId: string;
    membershipId: string;
    userId: string;
    hash: string;
    now: Date;
    expiresAt: Date;
  }): Promise<void>;
}

export interface RequestDeps extends AuthDeps {
  limitEmail: Limiter;
  limitIp: Limiter;
  store: LinkStore;
  mailer: { send(m: { to: string[]; subject: string; text: string }): Promise<unknown> };
  /** Runs after the response (Next `after`). */
  after(fn: () => Promise<void>): void;
}

export interface VerifyDeps extends AuthDeps {
  limitIp: Limiter;
  redeem(
    hash: string,
    tenantId: string,
    now: Date,
  ): Promise<{ membershipId: string; userId: string } | null>;
  /** Membership check plus session insert in one tenant transaction. Null when the membership is not active. */
  openSession(i: {
    tenantId: string;
    membershipId: string;
    userId: string;
    now: Date;
  }): Promise<{ token: string; expiresAt: Date } | null>;
  revokeByHash(hash: string): Promise<void>;
  /** Housekeeping after a session is created. */
  prune(now: Date): Promise<void>;
}

export interface LogoutDeps extends AuthDeps {
  revokeByHash(hash: string): Promise<void>;
  userIdForHash(hash: string): Promise<string | null>;
  revokeAllForUser(userId: string): Promise<void>;
}

const MAX_BODY_BYTES = 2048;
const NO_STORE = { "cache-control": "no-store" };

const json = (status: number, body: Record<string, unknown>, extra?: Record<string, string>) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
const empty = (status: number, extra?: Record<string, string>) =>
  new Response(null, { status, headers: { ...NO_STORE, ...extra } });
/** Byte-identical for every request outcome that must not leak registration. */
const accepted = () => json(202, { ok: true });
const invalidOrExpired = () => json(400, { error: "invalid_or_expired" });

const errClass = (e: unknown) => (e instanceof Error ? e.name : "UnknownError");

/** Origin header host must equal the APP_ORIGIN host. */
export function sameAppOrigin(req: Request, appOrigin: string | undefined): boolean {
  const origin = req.headers.get("origin");
  if (!origin || !appOrigin) return false;
  try {
    return new URL(origin).host === new URL(appOrigin).host;
  } catch {
    return false;
  }
}

type Guarded = { ok: true; body: unknown } | { ok: false; res: Response };

/** Same-origin (403 empty), JSON content type (415), size cap and JSON parse (400). */
async function guardPost(req: Request, deps: AuthDeps): Promise<Guarded> {
  if (!sameAppOrigin(req, deps.appOrigin)) return { ok: false, res: empty(403) };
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

export async function handleRequestLink(
  req: Request,
  tenant: { tenantId: string; slug: string },
  deps: RequestDeps,
): Promise<Response> {
  const g = await guardPost(req, deps);
  if (!g.ok) return g.res;
  const parsed = RequestLinkBodySchema.safeParse(g.body);
  if (!parsed.success) return json(400, { error: "invalid_request" });
  const { email } = parsed.data;
  const ip = deps.clientIp(req.headers);

  // Both counters always move, before any lookup. Over the limit: do nothing more, answer the same way.
  const okEmail = await deps.limitEmail(`auth-link:email:${email}`);
  const okIp = await deps.limitIp(`auth-link:ip:${ip}`);
  if (!okEmail || !okIp) {
    deps.report("link_limited");
    return accepted();
  }

  const now = deps.now();
  const fresh = generateToken(); // always generated: equalises CPU between known and unknown addresses
  try {
    const member = await deps.store.findActiveMember(tenant.tenantId, email);
    if (member && deps.appOrigin) {
      await deps.store.issueToken({
        tenantId: tenant.tenantId,
        membershipId: member.membershipId,
        userId: member.userId,
        hash: fresh.hash,
        now,
        expiresAt: new Date(now.getTime() + LINK_TTL_MS),
      });
      const mail = buildSignInMail({
        orgName: member.orgName,
        slug: tenant.slug,
        token: fresh.token,
        origin: deps.appOrigin,
      });
      deps.after(async () => {
        try {
          await deps.mailer.send({ to: [email], ...mail });
        } catch (e) {
          deps.report("mail_failed", errClass(e));
        }
      });
      deps.report("link_requested");
    }
  } catch (e) {
    deps.report("link_error", errClass(e));
  }
  return accepted();
}

export async function handleVerify(
  req: Request,
  tenant: { tenantId: string; slug: string },
  deps: VerifyDeps,
): Promise<Response> {
  const g = await guardPost(req, deps);
  if (!g.ok) return g.res;
  const parsed = VerifyBodySchema.safeParse(g.body);
  if (!parsed.success) return invalidOrExpired();
  if (!(await deps.limitIp(`auth-verify:ip:${deps.clientIp(req.headers)}`))) {
    deps.report("verify_limited");
    return invalidOrExpired();
  }
  const now = deps.now();
  try {
    const hit = await deps.redeem(hashToken(parsed.data.token), tenant.tenantId, now);
    if (!hit) {
      deps.report("verify_failed");
      return invalidOrExpired();
    }
    // A pre-existing cookie for this tenant is deleted first (no fixation; the new token is always fresh).
    const old = readCookie(req.headers.get("cookie"), cookieName(tenant.slug, deps.dev));
    if (old) await deps.revokeByHash(hashToken(old));
    const session = await deps.openSession({ tenantId: tenant.tenantId, ...hit, now });
    if (!session) {
      deps.report("verify_failed");
      return invalidOrExpired();
    }
    await deps.prune(now);
    deps.report("session_created");
    return json(
      200,
      { ok: true, next: `/t/${tenant.slug}` },
      {
        "set-cookie": serializeSessionCookie(tenant.slug, session.token, session.expiresAt, {
          dev: deps.dev,
          now,
        }),
      },
    );
  } catch (e) {
    deps.report("verify_error", errClass(e));
    return invalidOrExpired();
  }
}

export async function handleLogout(
  req: Request,
  slug: string,
  deps: LogoutDeps,
): Promise<Response> {
  if (!sameAppOrigin(req, deps.appOrigin)) return empty(403);
  const token = readCookie(req.headers.get("cookie"), cookieName(slug, deps.dev));
  if (token) await deps.revokeByHash(hashToken(token));
  return empty(204, { "set-cookie": clearSessionCookie(slug, { dev: deps.dev }) });
}

export async function handleLogoutAll(
  req: Request,
  slug: string,
  deps: LogoutDeps,
): Promise<Response> {
  if (!sameAppOrigin(req, deps.appOrigin)) return empty(403);
  const token = readCookie(req.headers.get("cookie"), cookieName(slug, deps.dev));
  const userId = token ? await deps.userIdForHash(hashToken(token)) : null;
  if (!userId) return empty(401, { "set-cookie": clearSessionCookie(slug, { dev: deps.dev }) });
  await deps.revokeAllForUser(userId);
  return empty(204, { "set-cookie": clearSessionCookie(slug, { dev: deps.dev }) });
}

// ---------- production store and deps (DB-backed) ----------

export const dbLinkStore: LinkStore = {
  async findActiveMember(tenantId, email) {
    const userId = await findUserIdByEmail(email);
    if (!userId) return null;
    return withTenant(parseTenantId(tenantId), async (tx) => {
      const [m] = await tx
        .from(memberships)
        .where(and(eq(memberships.userId, userId), eq(memberships.status, "active"))!);
      if (!m) return null;
      const [org] = await tx.from(organisations);
      // T-138: a suspended tenant gets the same generic outcome as an unknown member.
      if (org?.status === "suspended") return null;
      return { membershipId: m.id, userId, orgName: org?.name ?? "" };
    });
  },
  async issueToken(i) {
    const exec = await runtimeExec();
    await deleteUnusedLoginTokens(exec, i.membershipId);
    await insertLoginTokenRow(exec, { tokenHash: i.hash, ...i });
    await pruneExpired(exec, i.now);
  },
};

export const dbVerifyOps = {
  async redeem(hash: string, tenantId: string, now: Date) {
    return redeemLoginTokenRow(await runtimeExec(), hash, tenantId, now);
  },
  async openSession(i: { tenantId: string; membershipId: string; userId: string; now: Date }) {
    return withTenant(parseTenantId(i.tenantId), async (tx) => {
      const [m] = await tx.from(memberships).where(eq(memberships.id, i.membershipId));
      if (!m || m.status !== "active" || m.userId !== i.userId) return null;
      const [org] = await tx.from(organisations);
      if (org?.status === "suspended") return null;
      // tenant-raw: sessions is identity class, written in the same tx as the membership check
      return createSession(tx.raw, { ...i, role: m.role as SessionRole });
    });
  },
  async revokeByHash(hash: string) {
    await revokeSession(hash);
  },
  async prune(now: Date) {
    await pruneExpired(await runtimeExec(), now);
  },
  async userIdForHash(hash: string) {
    return (await selectSessionRow(await runtimeExec(), hash))?.userId ?? null;
  },
  async revokeAllForUser(userId: string) {
    await revokeAllForUser(userId);
  },
};
