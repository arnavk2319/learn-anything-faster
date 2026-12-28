// T-130: withTenant against the local T-127 Postgres, connected as a throwaway non-bypass laf_runtime role.
// The role password is generated per run and never written anywhere. A scratch database is created and removed.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";
import { assertRuntimeRole } from "../../apps/web/lib/db/assert-runtime-role";
import { TenantMismatchError } from "../../apps/web/lib/db/errors";
import { makeTenantTx } from "../../apps/web/lib/db/tenant-tx";
import * as schema from "../../apps/web/db/schema";
import { drizzle, eq, sql as schema_sql } from "../../apps/web/lib/db/testing";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE)
  console.warn(
    "[with-tenant] local Postgres unavailable: integration tests SKIPPED (pnpm db:test:up)",
  );

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t130_${suffix}`;
const ROLE = `laf_t130_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`;

function urlFor(db: string, user?: string, password?: string): string {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
}

let admin: pg.Pool;
let owner: pg.Pool; // owner connection to the scratch db
let tenantA = "";
let tenantB = "";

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
  // Design section 7 grants, with a throwaway local password.
  await admin.query(
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
       CREATE ROLE laf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION; END IF;
       EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
  );
  // Per-file member role: never ALTER the shared laf_runtime password (other files and runs use it).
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
  // Seed two tenants as the owner (RLS bypassed by the superuser).
  const od = drizzle(owner, { schema });
  const [a, b] = await od
    .insert(schema.organisations)
    .values([
      { slug: `alpha-${suffix}`, name: "Alpha" },
      { slug: `bravo-${suffix}`, name: "Bravo" },
    ])
    .returning();
  tenantA = a!.id;
  tenantB = b!.id;
  const users = await od
    .insert(schema.users)
    .values(["u1", "u2", "u3", "u4"].map((n) => ({ email: mail(`${n}-${suffix}`) })))
    .returning();
  await od.insert(schema.memberships).values([
    { tenantId: tenantA, userId: users[0]!.id, status: "active" },
    { tenantId: tenantA, userId: users[1]!.id, status: "active" },
    { tenantId: tenantB, userId: users[2]!.id, status: "active" },
    { tenantId: tenantB, userId: users[3]!.id, status: "active" },
  ]);
  await od.insert(schema.tenantSlugs).values({ slug: `alpha-${suffix}`, tenantId: tenantA });
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "5";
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

const runtimeClient = () => {
  const p = new pg.Pool({ connectionString: urlFor(DB, ROLE, ROLE_PW), max: 1 });
  p.on("error", () => undefined);
  return p;
};

describe.skipIf(!AVAILABLE)("withTenant (non-bypass runtime role)", () => {
  it("isolates reads and rejects a foreign-tenant insert", async () => {
    const { withTenant, parseTenantId } = await import("../../apps/web/lib/db");
    const A = parseTenantId(tenantA);
    const B = parseTenantId(tenantB);
    const seen = async (id: typeof A) =>
      withTenant(id, async (tx) => {
        // tenant-raw: asserting RLS independent of the explicit filter
        const r = await tx.raw.execute(schema_sql`select tenant_id from memberships`);
        return r.rows.map((x) => (x as { tenant_id: string }).tenant_id);
      });
    const a = await seen(A);
    const b = await seen(B);
    expect(a.length).toBe(2);
    expect(new Set(a)).toEqual(new Set([tenantA]));
    expect(b.length).toBe(2);
    expect(new Set(b)).toEqual(new Set([tenantB]));

    // Helper-level: rejected before sending, and RLS WITH CHECK rejects it if the helper is bypassed.
    await expect(
      withTenant(A, (tx) =>
        tx.insert(schema.memberships).values({ tenantId: tenantB, userId: crypto.randomUUID() }),
      ),
    ).rejects.toThrow(TenantMismatchError);
    await expect(
      withTenant(A, async (tx) => {
        // tenant-raw: proving the database itself rejects a cross-tenant insert
        await tx.raw
          .insert(schema.memberships)
          .values({ tenantId: tenantB, userId: crypto.randomUUID() });
      }),
    ).rejects.toMatchObject({ cause: { code: expect.stringMatching(/^(42501|23503)$/) } });
  });

  it("tx.from returns only own rows without a caller where (filter layer, as owner)", async () => {
    const od = drizzle(owner, { schema });
    const rows = await od.transaction(async (tx) =>
      makeTenantTx(tx, tenantA, (q) => q as PromiseLike<unknown[]>).from(schema.memberships),
    );
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.tenantId === tenantA)).toBe(true);
  });

  it("tx builders AND the caller's where with the tenant filter", async () => {
    const { withTenant, parseTenantId } = await import("../../apps/web/lib/db");
    const rows = await withTenant(parseTenantId(tenantA), (tx) =>
      tx.from(schema.memberships).where(eq(schema.memberships.status, "active")),
    );
    expect(rows.length).toBe(2);
  });

  it("leaves app.tenant_id empty on a reused connection after commit and rollback", async () => {
    const pool = runtimeClient();
    try {
      for (const finish of ["commit", "rollback"]) {
        await pool.query("begin");
        await pool.query("select set_config('app.tenant_id', $1, true)", [tenantA]);
        await pool.query(finish);
        const r = await pool.query("select current_setting('app.tenant_id') as v");
        expect(r.rows[0].v).toBe("");
      }
    } finally {
      await pool.end();
    }
  });

  it("errors with 22P02, not an empty result, when run without the helper", async () => {
    const pool = runtimeClient(); // one connection: reused after a tenant tx has set and cleared the setting
    try {
      await pool.query("begin");
      await pool.query("select set_config('app.tenant_id', $1, true)", [tenantA]);
      await pool.query("commit");
      await expect(pool.query("select * from memberships")).rejects.toMatchObject({
        code: "22P02",
      });
    } finally {
      await pool.end();
    }
  });

  it("200 concurrent alternating-tenant transactions over a 5-connection pool leak nothing", async () => {
    const { withTenant, parseTenantId } = await import("../../apps/web/lib/db");
    const ids = [parseTenantId(tenantA), parseTenantId(tenantB)];
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => {
        const id = ids[i % 2]!;
        return withTenant(id, async (tx) => {
          const rows = await tx.from(schema.memberships);
          // tenant-raw: RLS-only view, without the explicit filter
          const all = await tx.raw.execute(schema_sql`select tenant_id from memberships`);
          return {
            id,
            own: rows.map((r) => r.tenantId),
            rls: all.rows.map((r) => (r as { tenant_id: string }).tenant_id),
          };
        });
      }),
    );
    let cross = 0;
    for (const r of results) {
      expect(r.own.length).toBe(2);
      expect(r.rls.length).toBe(2);
      cross += [...r.own, ...r.rls].filter((t) => t !== r.id).length;
    }
    expect(cross).toBe(0);
  });

  it("startup role check passes for laf_runtime and fails for the owner", async () => {
    const rt = runtimeClient();
    try {
      await expect(assertRuntimeRole(rt as never)).resolves.toBeUndefined();
    } finally {
      await rt.end();
    }
    await expect(assertRuntimeRole(owner as never)).rejects.toThrow(/unsafe/);
  });
});
