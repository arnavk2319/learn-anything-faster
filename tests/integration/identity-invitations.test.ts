// T-134: company invitations against the local T-127 Postgres, as a non-bypass laf_runtime member role.
// Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";
import * as schema from "../../apps/web/db/schema";
import { drizzle } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE)
  console.warn("[identity-invitations] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t134_${suffix}`;
const ROLE = `laf_t134_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const ORIGIN = "http://localhost:3000";
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`.toLowerCase();
const slugA = `alpha-${suffix}`;
const slugB = `bravo-${suffix}`;

const urlFor = (db: string, user?: string, password?: string) => {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
};

let admin: pg.Pool;
let owner: pg.Pool;
let tenantA = "";
let tenantB = "";
let adminA = { user: "", membership: "" };
let adminB = { user: "", membership: "" };
let memberA = { user: "", membership: "", email: "" }; // active learner of A

async function applyMigrations(pool: pg.Pool): Promise<void> {
  const dir = join(process.cwd(), "apps/web/db/migrations");
  const ups = readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
  for (const f of ups) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await pool.query(stmt);
    }
  }
}

beforeAll(async () => {
  if (!AVAILABLE) return;
  admin = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  admin.on("error", () => undefined);
  await admin.query(`CREATE DATABASE ${DB}`);
  owner = new pg.Pool({ connectionString: urlFor(DB), max: 4 });
  owner.on("error", () => undefined);
  await applyMigrations(owner);
  await admin.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
         CREATE ROLE laf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
       END IF;
     EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
  );
  await admin.query(
    `CREATE ROLE ${ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${ROLE_PW}' IN ROLE laf_runtime`,
  );
  await admin.query(`GRANT CONNECT ON DATABASE ${DB} TO ${ROLE}`);
  for (const stmt of [
    `GRANT USAGE ON SCHEMA public TO ${ROLE}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`,
  ]) {
    await owner.query(stmt);
  }
  const od = drizzle(owner, { schema });
  const [a, b] = await od
    .insert(schema.organisations)
    .values([
      { slug: slugA, name: "Alpha" },
      { slug: slugB, name: "Bravo" },
    ])
    .returning();
  tenantA = a!.id;
  tenantB = b!.id;
  await od.insert(schema.tenantSlugs).values([
    { slug: slugA, tenantId: tenantA },
    { slug: slugB, tenantId: tenantB },
  ]);
  const us = await od
    .insert(schema.users)
    .values(["admA", "admB", "memA"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  const ms = await od
    .insert(schema.memberships)
    .values([
      { tenantId: tenantA, userId: us[0]!.id, status: "active", role: "tenant_admin" },
      { tenantId: tenantB, userId: us[1]!.id, status: "active", role: "tenant_admin" },
      { tenantId: tenantA, userId: us[2]!.id, status: "active" },
    ])
    .returning();
  adminA = { user: us[0]!.id, membership: ms[0]!.id };
  adminB = { user: us[1]!.id, membership: ms[1]!.id };
  memberA = { user: us[2]!.id, membership: ms[2]!.id, email: us[2]!.email };
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "30";
  process.env.NODE_ENV = "test";
});

afterAll(async () => {
  if (!AVAILABLE) return;
  const { closeRuntimePool } = await import("../../apps/web/lib/db/pool");
  await closeRuntimePool();
  await owner.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} `);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
});

type Sent = { to: string[]; subject: string; text: string };

async function harness(opts: { now?: () => Date; limit?: boolean; seat?: boolean } = {}) {
  const [inv, db, tenant] = await Promise.all([
    import("../../apps/web/lib/identity/invitations"),
    import("../../apps/web/lib/db"),
    import("../../apps/web/lib/tenant/resolve"),
  ]);
  const now = opts.now ?? (() => new Date());
  const sent: Sent[] = [];
  const pending: (() => Promise<void>)[] = [];
  const reports: unknown[][] = [];
  const failMail = { on: false };
  const deps: import("../../apps/web/lib/identity/invitations").InviteDeps = {
    now,
    appOrigin: ORIGIN,
    limit: async () => opts.limit !== false,
    checkAllowed: async () =>
      opts.seat === false ? { ok: false, reason: "seat_limit" } : { ok: true },
    mailer: {
      send: async (x: Sent) => {
        if (failMail.on) throw new Error("smtp down");
        sent.push(x);
      },
    },
    after: (fn) => void pending.push(fn),
    report: (...a) => void reports.push(a),
  };
  const acceptDeps: import("../../apps/web/lib/identity/invitations").AcceptDeps = {
    now,
    appOrigin: ORIGIN,
    clientIp: () => "9.9.9.9",
    limitIp: async () => opts.limit !== false,
    revokeByHash: async () => undefined,
    report: (...a) => void reports.push(a),
    dev: true,
  };
  const ctxFor = (
    tenantId: string,
    who: typeof adminA,
    slug: string,
    tx: never,
    params: unknown = {},
  ) =>
    ({
      tx,
      tenantId,
      params,
      session: {
        userId: who.user,
        tenantIds: [tenantId],
        sessionTenantId: tenantId,
        membershipId: who.membership,
        role: "tenant_admin",
      },
      decision: { allow: true, scope: "tenant" },
      resource: { tenantId },
      req: new Request(`${ORIGIN}/t/${slug}/api/invitations`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify(params),
      }),
    }) as never;
  async function create(
    email: string,
    body: Record<string, unknown> = {},
    tenant_: "A" | "B" = "A",
  ) {
    const tenantId = tenant_ === "A" ? tenantA : tenantB;
    const slug = tenant_ === "A" ? slugA : slugB;
    const who = tenant_ === "A" ? adminA : adminB;
    const req = new Request(`${ORIGIN}/t/${slug}/api/invitations`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ email, ...body }),
    });
    const res = await db.withTenant(db.parseTenantId(tenantId), async (tx) => {
      const c = ctxFor(tenantId, who, slug, tx as never);
      return inv.createInvitation({ ...(c as object), req } as never, deps);
    });
    await Promise.all(pending.splice(0).map((f) => f()));
    return res;
  }
  async function asAdmin<T>(
    tenant_: "A" | "B",
    fn: (c: never) => Promise<T>,
    params: unknown = {},
  ) {
    const tenantId = tenant_ === "A" ? tenantA : tenantB;
    const slug = tenant_ === "A" ? slugA : slugB;
    const who = tenant_ === "A" ? adminA : adminB;
    return db.withTenant(db.parseTenantId(tenantId), (tx) =>
      fn(ctxFor(tenantId, who, slug, tx as never, params)),
    );
  }
  const tokenFrom = (s: Sent) => /#t=(\S+)/.exec(s.text)![1]!;
  async function accept(slug: string, token: string, override?: Partial<typeof acceptDeps>) {
    const r = await tenant.resolveTenant(slug);
    if (!r.ok) throw new Error("tenant");
    return inv.handleAccept(
      new Request(`${ORIGIN}/t/${slug}/auth/accept-invite`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token }),
      }),
      { tenantId: r.tenantId as string, slug },
      { ...acceptDeps, ...override },
    );
  }
  return { inv, sent, reports, deps, failMail, create, asAdmin, tokenFrom, accept };
}

const one = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

describe.skipIf(!AVAILABLE)("invitations", () => {
  it("create sends one mail with a fragment link; only the hash is stored", async () => {
    const h = await harness();
    const email = mail(`new1-${suffix}`);
    const res = await h.create(email);
    expect(res.status).toBe(202);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.to).toEqual([email]);
    expect(h.sent[0]!.text).toMatch(new RegExp(`${ORIGIN}/t/${slugA}/invite#t=[A-Za-z0-9_-]{43}`));
    const token = h.tokenFrom(h.sent[0]!);
    const rows = await one("select * from invitations where email = $1", [email]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toMatch(/^[0-9a-f]{64}$/);
    for (const t of ["invitations", "users", "memberships", "sessions"]) {
      const dump = JSON.stringify(await one(`select * from ${t}`));
      expect(dump).not.toContain(token);
    }
  });

  it("redeems once, signs in, and a second redeem fails", async () => {
    const h = await harness();
    const email = mail(`new2-${suffix}`);
    await h.create(email, { role: "tenant_admin" });
    const token = h.tokenFrom(h.sent[0]!);
    const ok = await h.accept(slugA, token);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, next: `/t/${slugA}` });
    expect(ok.headers.get("set-cookie")).toBeTruthy();
    const m = await one(
      "select m.role, m.status from memberships m join users u on u.id = m.user_id where u.email = $1",
      [email],
    );
    expect(m).toEqual([{ role: "tenant_admin", status: "active" }]);
    const again = await h.accept(slugA, token);
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "invalid_or_expired" });
  });

  it("20 parallel redemptions yield exactly one success", async () => {
    const h = await harness();
    const email = mail(`race-${suffix}`);
    await h.create(email);
    const token = h.tokenFrom(h.sent[0]!);
    const results = await Promise.all(Array.from({ length: 20 }, () => h.accept(slugA, token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 400)).toHaveLength(19);
    const n = await one(
      "select (select count(*)::int from memberships m join users u on u.id = m.user_id where u.email = $1) as m, (select count(*)::int from sessions s join users u on u.id = s.user_id where u.email = $1) as s",
      [email],
    );
    expect(n[0]).toEqual({ m: 1, s: 1 });
  });

  it("expiry uses the injected clock: ok just before, fails at expires_at", async () => {
    const t0 = new Date("2030-01-01T00:00:00Z");
    let clock = t0;
    const h = await harness({ now: () => clock });
    const e1 = mail(`exp1-${suffix}`);
    const e2 = mail(`exp2-${suffix}`);
    await h.create(e1);
    await h.create(e2);
    const [t1, t2] = h.sent.map(h.tokenFrom);
    const expiresAt = new Date(t0.getTime() + 7 * 24 * 3600 * 1000);
    clock = new Date(expiresAt.getTime() - 1);
    expect((await h.accept(slugA, t1!)).status).toBe(200);
    clock = expiresAt;
    const late = await h.accept(slugA, t2!);
    const unknown = await h.accept(slugA, "A".repeat(43));
    expect(late.status).toBe(400);
    expect(await late.json()).toEqual(await unknown.json());
  });

  it("create answers identically for known and unknown emails; mail only when a row was written", async () => {
    const h = await harness();
    const a = await h.create(mail(`unk-${suffix}`));
    const b = await h.create(memberA.email);
    const aText = await a.text();
    expect(b.status).toBe(a.status);
    expect(await b.text()).toBe(aText);
    expect([...b.headers.keys()].sort()).toEqual([...a.headers.keys()].sort());
    expect(h.sent).toHaveLength(1);
    // A mail failure never changes the response.
    h.failMail.on = true;
    const c = await h.create(mail(`fail-${suffix}`));
    expect(c.status).toBe(202);
    expect(await c.text()).toBe(aText);
  });

  it("resend leaves one unused invitation; the older token stops working", async () => {
    const h = await harness();
    const email = mail(`resend-${suffix}`);
    await h.create(email);
    await h.create(email, { role: "tenant_admin" });
    await h.create(email);
    const open = await one("select role from invitations where email = $1 and used_at is null", [
      email,
    ]);
    expect(open).toHaveLength(1);
    const [t1, , t3] = h.sent.map(h.tokenFrom);
    expect((await h.accept(slugA, t1!)).status).toBe(400);
    expect((await h.accept(slugA, t3!)).status).toBe(200);
  });

  it("tenant B cannot list or revoke tenant A invitations, nor redeem them", async () => {
    const h = await harness();
    const email = mail(`xt-${suffix}`);
    await h.create(email);
    const token = h.tokenFrom(h.sent[0]!);
    const [row] = await one("select id from invitations where email = $1", [email]);
    const listed = await h.asAdmin("B", (c) => h.inv.listInvitations(c, new Date()));
    expect(JSON.stringify(await listed.json())).not.toContain(email);
    const del = await h.asAdmin("B", (c) => h.inv.revokeInvitation(c, () => undefined), {
      id: row.id,
    });
    expect(del.status).toBe(204);
    expect(await one("select 1 from invitations where id = $1", [row.id])).toHaveLength(1);
    expect((await h.accept(slugB, token)).status).toBe(400);
    expect(
      await one("select 1 from invitations where id = $1 and used_at is null", [row.id]),
    ).toHaveLength(1);
  });

  it("revoke makes the token fail; re-create works", async () => {
    const h = await harness();
    const email = mail(`rev-${suffix}`);
    await h.create(email);
    const [row] = await one("select id from invitations where email = $1", [email]);
    const del = await h.asAdmin("A", (c) => h.inv.revokeInvitation(c, () => undefined), {
      id: row.id,
    });
    expect(del.status).toBe(204);
    expect((await h.accept(slugA, h.tokenFrom(h.sent[0]!))).status).toBe(400);
    await h.create(email);
    expect((await h.accept(slugA, h.tokenFrom(h.sent[1]!))).status).toBe(200);
  });

  it("a failure after the claim rolls everything back", async () => {
    const h = await harness();
    const email = mail(`rb-${suffix}`);
    await h.create(email);
    const token = h.tokenFrom(h.sent[0]!);
    const res = await h.accept(slugA, token, {
      createSession: async () => {
        throw new Error("boom");
      },
    });
    expect(res.status).toBe(400);
    expect(
      await one("select 1 from invitations where email = $1 and used_at is null", [email]),
    ).toHaveLength(1);
    expect(await one("select 1 from users where email = $1", [email])).toHaveLength(0);
    expect((await h.accept(slugA, token)).status).toBe(200);
  });

  it("active members keep their role; deactivated members are re-admitted", async () => {
    const h = await harness();
    const { hashToken, generateToken } = await import("../../apps/web/lib/identity/tokens");
    const seed = async (email: string, role: string) => {
      const { token } = generateToken();
      await owner.query(
        "insert into invitations (tenant_id, email, role, invited_by, token_hash, expires_at) values ($1,$2,$3,$4,$5, now() + interval '1 day')",
        [tenantA, email, role, adminA.user, hashToken(token)],
      );
      return token;
    };
    // active learner invited as admin: role unchanged
    expect((await h.accept(slugA, await seed(memberA.email, "tenant_admin"))).status).toBe(200);
    expect(
      (await one("select role from memberships where id = $1", [memberA.membership]))[0].role,
    ).toBe("learner");
    // deactivated member invited as learner: active again
    const [u] = await one("insert into users (email) values ($1) returning id", [
      mail(`deact-${suffix}`),
    ]);
    await owner.query(
      "insert into memberships (tenant_id, user_id, role, status, deactivated_at) values ($1,$2,'learner','deactivated', now())",
      [tenantA, u.id],
    );
    expect((await h.accept(slugA, await seed(mail(`deact-${suffix}`), "learner"))).status).toBe(
      200,
    );
    const m = await one("select status, deactivated_at from memberships where user_id = $1", [
      u.id,
    ]);
    expect(m).toEqual([{ status: "active", deactivated_at: null }]);
  });

  it("limits fail closed: 429 with nothing sent; seat hook refusal is 409", async () => {
    const limited = await harness({ limit: false });
    const res = await limited.create(mail(`lim-${suffix}`));
    expect(res.status).toBe(429);
    expect(limited.sent).toHaveLength(0);
    expect(
      await one("select 1 from invitations where email = $1", [mail(`lim-${suffix}`)]),
    ).toHaveLength(0);
    const seat = await harness({ seat: false });
    const r2 = await seat.create(mail(`seat-${suffix}`));
    expect(r2.status).toBe(409);
    expect(await r2.json()).toEqual({ error: "limit_reached" });
    // accept limit: generic failure
    const t = await harness();
    await t.create(mail(`accl-${suffix}`));
    const blocked = await t.accept(slugA, t.tokenFrom(t.sent[0]!), { limitIp: async () => false });
    expect(blocked.status).toBe(400);
  });
});
