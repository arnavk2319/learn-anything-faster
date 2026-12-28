// T-139: demo tenant seed against the local Postgres as a non-bypass laf_runtime member role. Scratch database
// per run; the role password is generated and never written anywhere. Mail is an in-memory fake (Mailpit not needed).
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[demo-seed] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t139_${suffix}`;
const ROLE = `laf_t139_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const AT = String.fromCharCode(64);
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`.toLowerCase();

const urlFor = (db: string, user?: string, password?: string) => {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
};
const RUNTIME_URL = () => urlFor(DB, ROLE, ROLE_PW);

let admin: pg.Pool;
let owner: pg.Pool;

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
  process.env.DATABASE_URL_RUNTIME = RUNTIME_URL();
  process.env.DB_POOL_MAX = "10";
  process.env.NODE_ENV = "test";
  // v1 never reads the owner connection strings.
  delete process.env.DATABASE_URL;
  delete process.env.DATABASE_URL_UNPOOLED;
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

const one = async (sql: string, args: unknown[] = []) => (await owner.query(sql, args)).rows;

async function run(argv: string[], envOver: Record<string, string> = {}) {
  const [{ runDemoSeed }, { assertRuntimeRole }, pool] = await Promise.all([
    import("../../apps/web/lib/tenant/demo-seed"),
    import("../../apps/web/lib/db/assert-runtime-role"),
    import("../../apps/web/lib/db/pool"),
  ]);
  const out: string[] = [];
  const err: string[] = [];
  const code = await runDemoSeed(
    argv,
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    {
      env: { DATABASE_URL_RUNTIME: RUNTIME_URL(), NODE_ENV: "test", ...envOver },
      now: () => new Date(),
      assertRole: async () => assertRuntimeRole(await pool.getRuntimeHandle()),
    },
  );
  return { code, text: [...out, ...err].join("\n") };
}

const demoCounts = () =>
  one(
    `select (select count(*) from memberships m join organisations o on o.id = m.tenant_id where o.slug = 'demo-co')::int m,
            (select count(*) from invitations i join organisations o on o.id = i.tenant_id where o.slug = 'demo-co')::int i,
            (select count(*) from progress p join organisations o on o.id = p.tenant_id where o.slug = 'demo-co')::int p,
            (select count(*) from path_assignments a join organisations o on o.id = a.tenant_id where o.slug = 'demo-co')::int a,
            (select count(*) from users where email like '%${AT}example.test')::int u`,
  );

describe.skipIf(!AVAILABLE)("demo tenant seed", () => {
  it("seeds a catalog-backed demo tenant, idempotently, with example.test emails only", async () => {
    await owner.query(
      "insert into roles (id, name, status) values ('r-a','A','live'),('r-b','B','live') on conflict do nothing",
    );
    for (let i = 1; i <= 5; i++)
      await owner.query(
        "insert into topics (id, name, area, why, est_hours) values ($1,'T','a','w',1) on conflict do nothing",
        [`demo-topic-${i}`],
      );
    const first = await run([]);
    expect(first.code).toBe(0);
    const c1 = await demoCounts();
    expect(c1[0]).toMatchObject({ i: 3 });
    expect(c1[0].m).toBeGreaterThanOrEqual(10);
    expect(c1[0].p).toBeGreaterThan(0);
    expect(c1[0].a).toBeGreaterThan(0);
    const admins = await one(
      "select count(*)::int n from memberships m join organisations o on o.id = m.tenant_id where o.slug = 'demo-co' and m.role = 'tenant_admin' and m.status = 'active'",
    );
    expect(admins[0].n).toBe(1);
    const second = await run([]);
    expect(second.code).toBe(0);
    expect(await demoCounts()).toEqual(c1);
    expect(second.text).not.toContain("postgres://");
    const emails = [
      ...(await one("select email from users")),
      ...(await one("select email from invitations")),
    ];
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) expect(e.email).toMatch(/example\.test$/);
  });

  it("--reset removes only demo rows and leaves another tenant untouched", async () => {
    const { createTenant } = await import("../../apps/web/lib/tenant/provision");
    const out = await createTenant(
      {
        now: () => new Date(),
        newId: () => crypto.randomUUID(),
        appOrigin: "http://localhost:3000",
        mailer: { send: async () => undefined },
      },
      { slug: `other-${suffix}`, name: "Other Co", adminEmail: mail(`other-${suffix}`) },
    );
    expect(out.kind).toBe("created");
    const snap = () =>
      one(
        "select (select count(*) from organisations where slug <> 'demo-co')::int o, (select count(*) from invitations where tenant_id <> 'd3a0de00-0000-4000-8000-000000000139')::int i, (select count(*) from users where email not like 'demo-%')::int u, (select count(*) from tenant_slugs where slug <> 'demo-co')::int s",
      );
    const before = await snap();
    const r = await run(["--reset"]);
    expect(r.code).toBe(0);
    expect((await demoCounts())[0]).toMatchObject({ m: 0, i: 0, p: 0, a: 0 });
    expect(await one("select 1 from organisations where slug = 'demo-co'")).toHaveLength(0);
    expect(await one("select 1 from tenant_slugs where slug = 'demo-co'")).toHaveLength(0);
    expect(await one("select 1 from users where email like 'demo-%'")).toHaveLength(0);
    expect(await snap()).toEqual(before);
    expect(before[0].o).toBeGreaterThanOrEqual(1);
    // second reset is a no-op, reseed works again
    expect((await run(["--reset"])).code).toBe(0);
    expect((await run([])).code).toBe(0);
  });

  it("refuses under NODE_ENV=production, a non-local host and unknown flags, touching nothing", async () => {
    await run(["--reset"]);
    const prod = await run([], { NODE_ENV: "production" });
    expect(prod.code).toBe(1);
    expect(prod.text).toMatch(/production/);
    const vercel = await run([], { VERCEL_ENV: "production" });
    expect(vercel.code).toBe(1);
    const remote = await run([], {
      DATABASE_URL_RUNTIME: `postgres://u:secret-pw${AT}db.neon.tech/x`,
    });
    expect(remote.code).toBe(1);
    expect(remote.text).toMatch(/not local/);
    expect(remote.text).not.toContain("secret-pw");
    expect((await run(["--nope"])).code).toBe(1);
    expect(await one("select 1 from organisations where slug = 'demo-co'")).toHaveLength(0);
  });

  it("every seeded email constant ends in @example.test", async () => {
    const m = await import("../../apps/web/lib/tenant/demo-seed");
    for (const e of m.DEMO_EMAILS) expect(e).toMatch(/example\.test$/);
  });
});
