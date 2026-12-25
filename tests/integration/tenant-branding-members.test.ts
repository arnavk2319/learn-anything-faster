// T-152: tenant branding (PUT) and member deactivate/reactivate against the local Postgres as a non-bypass runtime role.
// Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[branding-members] local Postgres unavailable: SKIPPED");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t152_${suffix}`;
const ROLE = `laf_t152_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const ORIGIN = "http://localhost:3000";
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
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
let rt: pg.Pool;
let tenantA = "";
let tenantB = "";
const mk = () => ({ user: "", membership: "", cookie: "" });
const A1 = mk(); // admin
const A2 = mk(); // learner
const A3 = mk(); // admin
const A4 = mk(); // learner (deactivate target)
const A5 = mk(); // invited
const B1 = mk(); // admin
type Who = ReturnType<typeof mk>;
const people: [Who, string, string, string, string][] = [];

type Exec = Parameters<(typeof import("../../apps/web/lib/identity/sessions"))["createSession"]>[0];
let exec: Exec;

async function newCookie(who: Who, slug: string, tenant: string, role: string) {
  const { createSession } = await import("../../apps/web/lib/identity/sessions");
  const s = await createSession(exec, {
    tenantId: tenant,
    membershipId: who.membership,
    userId: who.user,
    role: role as "learner" | "tenant_admin",
    now: new Date(),
  });
  who.cookie = `laf-${slug}=${s.token}`;
}

beforeAll(async () => {
  if (!AVAILABLE) return;
  admin = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  admin.on("error", () => undefined);
  await admin.query(`CREATE DATABASE ${DB}`);
  owner = new pg.Pool({ connectionString: urlFor(DB), max: 4 });
  owner.on("error", () => undefined);
  const dir = join(process.cwd(), "apps/web/db/migrations");
  const ups = readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
  for (const f of ups) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await owner.query(stmt);
    }
  }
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
  // The guarded tail of 0010, re-targeted at the scratch role after the blanket grants (as the isolation suite does).
  const tail = readFileSync(join(dir, "0010_t152_branding.sql"), "utf8")
    .split("--> statement-breakpoint")
    .find((s) => s.includes("laf_runtime"))!;
  await owner.query(tail.replaceAll("'laf_runtime'", `'${ROLE}'`).replaceAll("laf_runtime", ROLE));

  const orgs = await owner.query(
    "insert into organisations (slug, name) values ($1,'Alpha'), ($2,'Bravo') returning id, slug",
    [slugA, slugB],
  );
  tenantA = orgs.rows.find((r) => r.slug === slugA).id;
  tenantB = orgs.rows.find((r) => r.slug === slugB).id;
  await owner.query("insert into tenant_slugs (slug, tenant_id) values ($1,$2), ($3,$4)", [
    slugA,
    tenantA,
    slugB,
    tenantB,
  ]);
  const spec: [Who, string, string, string, string, string][] = [
    [A1, "a1", tenantA, slugA, "tenant_admin", "active"],
    [A2, "a2", tenantA, slugA, "learner", "active"],
    [A3, "a3", tenantA, slugA, "tenant_admin", "active"],
    [A4, "a4", tenantA, slugA, "learner", "active"],
    [A5, "a5", tenantA, slugA, "learner", "invited"],
    [B1, "b1", tenantB, slugB, "tenant_admin", "active"],
  ];
  for (const [who, n, tenant, slug, role, status] of spec) {
    who.user = (
      await owner.query("insert into users (email) values ($1) returning id", [
        mail(`${n}-${suffix}`),
      ])
    ).rows[0].id;
    who.membership = (
      await owner.query(
        "insert into memberships (tenant_id, user_id, role, status) values ($1,$2,$3,$4) returning id",
        [tenant, who.user, role, status],
      )
    ).rows[0].id;
    people.push([who, slug, tenant, role, status]);
  }
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "8";
  process.env.NODE_ENV = "test";
  rt = new pg.Pool({ connectionString: urlFor(DB, ROLE, ROLE_PW), max: 2 });
  rt.on("error", () => undefined);
  const { runtimeExec } = await import("../../apps/web/lib/db/identity-exec");
  exec = (await runtimeExec()) as unknown as Exec;
  for (const [who, slug, tenant, role, status] of people)
    if (status === "active") await newCookie(who, slug, tenant, role);
});

afterAll(async () => {
  if (!AVAILABLE) return;
  const { closeRuntimePool } = await import("../../apps/web/lib/db/pool");
  await closeRuntimePool();
  await rt.end();
  await owner.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} `);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
});

async function h(enabled = true, opts: { seat?: boolean; realLimit?: boolean } = {}) {
  const { putBranding, BRANDING_WRITES_PER_ADMIN_PER_HOUR } =
    await import("../../apps/web/lib/tenant/branding-handler");
  const svc = await import("../../apps/web/lib/members/service");
  const { createGuard, tenantResource } = await import("../../apps/web/lib/authz/guard");
  const { createSessionProvider } = await import("../../apps/web/lib/identity/session-provider");
  const { createDbLimiter } = await import("../../apps/web/lib/forms/rate-limit-db");
  const reports: string[] = [];
  const limit = async (membershipId: string, tx: { raw: unknown }) =>
    opts.realLimit
      ? createDbLimiter(
          // tenant-raw: test limiter on the guard's transaction
          tx.raw as never,
          BRANDING_WRITES_PER_ADMIN_PER_HOUR,
          3_600_000,
          { failClosed: true },
        )(`t152:${membershipId}`)
      : true;
  const bDeps = { limit, report: (t: string) => void reports.push(t) };
  const mDeps = {
    limit: async () => true,
    checkAllowed: async () =>
      opts.seat === false
        ? ({ ok: false, reason: "seat_limit" } as const)
        : ({ ok: true } as const),
    report: (t: string) => void reports.push(t),
  };
  const guard = createGuard({
    sessions: createSessionProvider({ dev: true }),
    appOrigin: () => ORIGIN,
    enabled: () => enabled,
  });
  const PUT = guard.withAuthz("branding.update", tenantResource, async (c) =>
    putBranding(c, bDeps as never),
  );
  const DEACT = guard.withAuthz("members.deactivate", svc.memberResolver, async (c) =>
    svc.deactivateMember(c as never, mDeps),
  );
  const REACT = guard.withAuthz("members.reactivate", svc.memberResolver, async (c) =>
    svc.reactivateMember(c as never, mDeps),
  );
  const put = (
    slug: string,
    body: unknown,
    cookie?: string,
    o: { ct?: string; origin?: string } = {},
  ) =>
    PUT(
      new Request(`${ORIGIN}/t/${slug}/api/branding`, {
        method: "PUT",
        headers: {
          origin: o.origin ?? ORIGIN,
          "content-type": o.ct ?? "application/json",
          ...(cookie ? { cookie } : {}),
        },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      { params: Promise.resolve({ slug }) },
    );
  const member =
    (kind: "deactivate" | "reactivate") => (slug: string, id: string, cookie?: string) =>
      (kind === "deactivate" ? DEACT : REACT)(
        new Request(`${ORIGIN}/t/${slug}/api/members/${id}/${kind}`, {
          method: "POST",
          headers: { origin: ORIGIN, ...(cookie ? { cookie } : {}) },
        }),
        { params: Promise.resolve({ slug, id }) },
      );
  return { put, deactivate: member("deactivate"), reactivate: member("reactivate"), reports };
}

const dbIt = AVAILABLE ? it : it.skip;
const rows = async (sql: string, args: unknown[] = []) =>
  (await owner.query(sql, args)).rows as Record<string, unknown>[];
const org = async (id: string) =>
  (await rows("select * from organisations where id = $1", [id]))[0]!;
const GOOD = { logoUrl: "https://cdn.acme-corp.com/logo.png", accentColor: "#1d3b2a" };

async function inTenant<T>(tenant: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await rt.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant_id', $1, true)", [tenant]);
    return await fn(c);
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}
const codeOf = async (tenant: string, sql: string, args: unknown[] = []) => {
  try {
    await inTenant(tenant, (c) => c.query(sql, args));
    return "none";
  } catch (e) {
    return (e as { code?: string }).code ?? "error";
  }
};

describe("migration 0010 as the runtime role", () => {
  dbIt("check constraints reject a bad logo URL and accent colour", async () => {
    const upd = (set: string) =>
      codeOf(tenantA, `update organisations set ${set} where id = $1`, [tenantA]);
    expect(await upd("logo_url = 'http://x'")).toBe("23514");
    expect(await upd("accent_color = 'red'")).toBe("23514");
    expect(await upd("accent_color = '#ABCDEF'")).toBe("23514");
  });
  dbIt(
    "name and slug are permission denied (status is allowed for suspend and resume); branding columns succeed for the current tenant only",
    async () => {
      for (const [col, v] of [
        ["name", "'zzz'"],
        ["slug", "'zzz-new'"],
      ] as const) {
        expect(
          await codeOf(tenantA, `update organisations set ${col} = ${v} where id = $1`, [tenantA]),
          col,
        ).toBe("42501");
      }
      expect(
        await codeOf(
          tenantA,
          "update organisations set logo_url = 'https://cdn.acme-corp.com/a.png' where id = $1",
          [tenantA],
        ),
      ).toBe("none");
      const n = await inTenant(
        tenantA,
        async (c) =>
          (
            await c.query("update organisations set accent_color = '#000000' where id = $1", [
              tenantB,
            ])
          ).rowCount,
      );
      expect(n).toBe(0);
      expect((await org(tenantB)).accent_color).toBeNull();
    },
  );
});

describe("PUT /t/[slug]/api/branding (T-152)", () => {
  dbIt("admin sets, reads back and clears logo and accent", async () => {
    const x = await h();
    const r = await x.put(slugA, GOOD, A1.cookie);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(await r.json()).toEqual(GOOD);
    expect(x.reports).toContain("branding_updated");
    const { sanitizeBranding } = await import("../../apps/web/lib/tenant/branding-schemas");
    const stored = await org(tenantA);
    expect(
      sanitizeBranding({ logoUrl: stored.logo_url, accentColor: stored.accent_color }),
    ).toEqual(GOOD);
    const cleared = await x.put(slugA, { logoUrl: null, accentColor: null }, A1.cookie);
    expect(await cleared.json()).toEqual({ logoUrl: null, accentColor: null });
  });

  dbIt("each rejected class returns 400 and leaves the row unchanged", async () => {
    const x = await h();
    await x.put(slugA, GOOD, A1.cookie);
    const before = await org(tenantA);
    const bad = [
      "http://acme.com/a.png",
      "https://127.0.0.1/a.png",
      "https://[::1]/",
      `https://user${String.fromCharCode(64)}acme.com/a.png`,
      "https://acme.com:8443/a.png",
      "https://app.internal/a.png",
      "https://acme.com/a.png#x",
      "javascript:alert(1)",
    ];
    for (const logoUrl of bad) {
      const r = await x.put(slugA, { logoUrl, accentColor: null }, A1.cookie);
      expect(r.status, logoUrl).toBe(400);
      expect(await r.json()).toEqual({ error: "invalid_logo_url" });
    }
    const low = await x.put(slugA, { logoUrl: null, accentColor: "#ffff00" }, A1.cookie);
    expect(await low.json()).toEqual({ error: "low_contrast" });
    const inv = await x.put(slugA, { logoUrl: null, accentColor: "red" }, A1.cookie);
    expect(await inv.json()).toEqual({ error: "invalid_accent" });
    const forged = await x.put(slugA, { ...GOOD, tenantId: tenantB }, A1.cookie);
    expect(forged.status).toBe(400);
    expect(await org(tenantA)).toEqual(before);
  });

  dbIt(
    "learner 403 empty, no cookie 401, cross-tenant 403 empty, non-JSON 415, cross-origin 403",
    async () => {
      const x = await h();
      const learner = await x.put(slugA, GOOD, A2.cookie);
      expect(learner.status).toBe(403);
      expect(await learner.text()).toBe("");
      expect((await x.put(slugA, GOOD)).status).toBe(401);
      const cross = await x.put(slugB, GOOD, A1.cookie.replace(`laf-${slugA}=`, `laf-${slugB}=`));
      expect(cross.status).toBe(403);
      expect(await cross.text()).toBe("");
      expect((await x.put(slugA, "x", A1.cookie, { ct: "text/plain" })).status).toBe(415);
      const co = await x.put(slugA, GOOD, A1.cookie, { origin: "https://evil.example.org" });
      expect(co.status).toBe(403);
      expect(await co.text()).toBe("");
    },
  );

  dbIt("admin B writes only B's row", async () => {
    const x = await h();
    const beforeA = await org(tenantA);
    const r = await x.put(slugB, { ...GOOD, accentColor: "#000000" }, B1.cookie);
    expect(r.status).toBe(200);
    expect(await org(tenantA)).toEqual(beforeA);
    expect((await org(tenantB)).accent_color).toBe("#000000");
  });

  dbIt("the 21st write in an hour is 429 with Retry-After", async () => {
    const x = await h(true, { realLimit: true });
    let last: Response | undefined;
    for (let i = 0; i < 21; i++) last = await x.put(slugA, GOOD, A1.cookie);
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBe("3600");
  });

  dbIt("the branding route cannot change status, name or slug", async () => {
    const x = await h();
    const before = await org(tenantA);
    for (const extra of [{ status: "suspended" }, { name: "x" }, { slug: "x-new" }]) {
      expect((await x.put(slugA, { ...GOOD, ...extra }, A1.cookie)).status).toBe(400);
    }
    expect(await x.put(slugA, GOOD, A1.cookie).then((r) => r.status)).toBe(200);
    const after = await org(tenantA);
    expect([after.status, after.name, after.slug]).toEqual([
      before.status,
      before.name,
      before.slug,
    ]);
  });

  dbIt("flag off gives an empty 404", async () => {
    const x = await h(false);
    const r = await x.put(slugA, GOOD, A1.cookie);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("");
  });

  dbIt("an out-of-band stored value is dropped at render time", async () => {
    const { sanitizeBranding } = await import("../../apps/web/lib/tenant/branding-schemas");
    // The DB check only guards shape; the host rules (loopback IP) are the render-time layer.
    await owner.query(
      "update organisations set logo_url = 'https://127.0.0.1/a.png' where id = $1",
      [tenantB],
    );
    const stored = await org(tenantB);
    expect(stored.logo_url).toBe("https://127.0.0.1/a.png");
    expect(sanitizeBranding({ logoUrl: stored.logo_url }).logoUrl).toBeNull();
    await owner.query("update organisations set logo_url = null where id = $1", [tenantB]);
  });
});

describe("member deactivate and reactivate (T-152)", () => {
  dbIt(
    "deactivate sets status, kills sessions and pending links, is idempotent, old cookie is 401",
    async () => {
      const x = await h();
      const { insertLoginTokenRow } = await import("../../apps/web/lib/db/identity-login-tokens");
      await insertLoginTokenRow(exec as never, {
        tokenHash: "a".repeat(64),
        tenantId: tenantA,
        membershipId: A4.membership,
        userId: A4.user,
        now: new Date(),
        expiresAt: new Date(Date.now() + 600_000),
      });
      expect(
        await rows("select 1 from sessions where membership_id = $1", [A4.membership]),
      ).toHaveLength(1);
      const r = await x.deactivate(slugA, A4.membership, A1.cookie);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ id: A4.membership, status: "deactivated" });
      const m = (
        await rows("select status, deactivated_at from memberships where id = $1", [A4.membership])
      )[0]!;
      expect(m.status).toBe("deactivated");
      expect(m.deactivated_at).not.toBeNull();
      expect(
        await rows("select 1 from sessions where membership_id = $1", [A4.membership]),
      ).toHaveLength(0);
      expect(
        await rows("select 1 from login_tokens where membership_id = $1", [A4.membership]),
      ).toHaveLength(0);
      expect((await x.deactivate(slugA, A4.membership, A1.cookie)).status).toBe(200);
      expect((await x.put(slugA, GOOD, A4.cookie)).status).toBe(401);
    },
  );

  dbIt(
    "bad ids: non-uuid 400, unknown 404, other tenant's id 404 with the row unchanged",
    async () => {
      const x = await h();
      expect((await x.deactivate(slugA, "not-a-uuid", A1.cookie)).status).toBe(400);
      expect(
        (await x.deactivate(slugA, "00000000-0000-4000-8000-000000000000", A1.cookie)).status,
      ).toBe(404);
      const other = await x.deactivate(slugB, A2.membership, B1.cookie);
      expect(other.status).toBe(404);
      expect(
        (await rows("select status from memberships where id = $1", [A2.membership]))[0]!.status,
      ).toBe("active");
    },
  );

  dbIt("self-deactivate and learner are empty 403", async () => {
    const x = await h();
    const self = await x.deactivate(slugA, A1.membership, A1.cookie);
    expect(self.status).toBe(403);
    expect(await self.text()).toBe("");
    const learner = await x.deactivate(slugA, A3.membership, A2.cookie);
    expect(learner.status).toBe(403);
    expect(await learner.text()).toBe("");
    expect(
      (await rows("select status from memberships where id = $1", [A3.membership]))[0]!.status,
    ).toBe("active");
  });

  dbIt(
    "20 concurrent mutual deactivations of two admins: one success, one admin always remains",
    async () => {
      const x = await h();
      const reset = () =>
        owner.query(
          "update memberships set status='active', deactivated_at=null where id = any($1)",
          [[A1.membership, A3.membership]],
        );
      for (let i = 0; i < 20; i++) {
        await reset();
        await newCookie(A1, slugA, tenantA, "tenant_admin");
        await newCookie(A3, slugA, tenantA, "tenant_admin");
        const rs = await Promise.all([
          x.deactivate(slugA, A3.membership, A1.cookie),
          x.deactivate(slugA, A1.membership, A3.cookie),
        ]);
        const codes = rs.map((r) => r.status).sort();
        expect(
          codes.filter((c) => c === 200),
          `iteration ${i}: ${codes}`,
        ).toHaveLength(1);
        expect([401, 409]).toContain(codes.find((c) => c !== 200));
        const active = await rows(
          "select 1 from memberships where tenant_id = $1 and role='tenant_admin' and status='active'",
          [tenantA],
        );
        expect(active.length).toBeGreaterThanOrEqual(1);
      }
      await reset();
      await newCookie(A1, slugA, tenantA, "tenant_admin");
      await newCookie(A3, slugA, tenantA, "tenant_admin");
    },
  );

  dbIt(
    "reactivate keeps the role; invited and active members are 409; seat hook 409; new session works",
    async () => {
      const x = await h();
      const r = await x.reactivate(slugA, A4.membership, A1.cookie);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ id: A4.membership, status: "active" });
      const m = (
        await rows("select role, status, deactivated_at from memberships where id = $1", [
          A4.membership,
        ])
      )[0]!;
      expect(m).toEqual({ role: "learner", status: "active", deactivated_at: null });
      await newCookie(A4, slugA, tenantA, "learner");
      // authenticated again: the learner now fails on role (empty 403), no longer on authentication (401)
      expect((await x.put(slugA, GOOD, A4.cookie)).status).toBe(403);
      for (const id of [A5.membership, A4.membership]) {
        const c = await x.reactivate(slugA, id, A1.cookie);
        expect(c.status).toBe(409);
        expect(await c.json()).toEqual({ error: "not_deactivated" });
      }
      await x.deactivate(slugA, A4.membership, A1.cookie);
      const seat = await (
        await h(true, { seat: false })
      ).reactivate(slugA, A4.membership, A1.cookie);
      expect(seat.status).toBe(409);
      expect(await seat.json()).toEqual({ error: "limit_reached" });
      expect(
        (await rows("select status from memberships where id = $1", [A4.membership]))[0]!.status,
      ).toBe("deactivated");
    },
  );

  dbIt("flag off gives an empty 404 for member routes", async () => {
    const x = await h(false);
    const r = await x.deactivate(slugA, A2.membership, A1.cookie);
    expect(r.status).toBe(404);
    expect(await r.text()).toBe("");
  });
});
