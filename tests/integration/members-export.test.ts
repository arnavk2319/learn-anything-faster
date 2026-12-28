// T-149: members CSV export against local Postgres as a non-bypass runtime role.
// Synthetic data only. Scratch database per run; the role password is generated and never written anywhere.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE) console.warn("[members-export] local Postgres unavailable: SKIPPED");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t149_${suffix}`;
const ROLE = `laf_t149_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const urlFor = (db: string, user?: string, password?: string) => {
  const u = new URL(OWNER_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
};

let admin: pg.Pool;
let owner: pg.Pool;
const T: Record<string, string> = {};

// Bulk-creates a tenant with n active learners. With `special`, the first email looks like a formula.
async function tenantWith(key: string, n: number, special = false) {
  const org = await owner.query(
    `INSERT INTO organisations (slug, name) VALUES ($1, $2) RETURNING id`,
    [`${key}-${suffix}`, key],
  );
  const id = org.rows[0].id as string;
  T[key] = id;
  await owner.query(
    `WITH u AS (
       INSERT INTO users (email)
       SELECT CASE WHEN $3::boolean AND g = 1 THEN '=cmd+x-' || $2::text || '@example.test'
              ELSE $1::text || '-' || g || '-' || $2::text || '@example.test' END
       FROM generate_series(1, $4::int) g RETURNING id)
     INSERT INTO memberships (tenant_id, user_id, status, role)
     SELECT $5::uuid, id, 'active', 'learner' FROM u`,
    [key, suffix, special, n, id],
  );
}

beforeAll(async () => {
  if (!AVAILABLE) return;
  admin = new pg.Pool({ connectionString: OWNER_URL, max: 2 });
  admin.on("error", () => undefined);
  await admin.query(`CREATE DATABASE ${DB}`);
  owner = new pg.Pool({ connectionString: urlFor(DB), max: 2 });
  owner.on("error", () => undefined);
  const dir = join(process.cwd(), "apps/web/db/migrations");
  for (const f of readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort()) {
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
  await tenantWith("fifty", 50, true);
  await tenantWith("full", 2000);
  await tenantWith("over", 2001);
  await tenantWith("other", 3);
  process.env.DATABASE_URL_RUNTIME = urlFor(DB, ROLE, ROLE_PW);
  process.env.DB_POOL_MAX = "3";
  process.env.NODE_ENV = "test";
}, 60_000);

afterAll(async () => {
  if (!AVAILABLE) return;
  const { closeRuntimePool } = await import("../../apps/web/lib/db/pool");
  await closeRuntimePool();
  await owner.end();
  await admin.query(`DROP DATABASE IF EXISTS ${DB} `);
  await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
  await admin.end();
}, 60_000);

const dbIt = AVAILABLE ? it : it.skip;

async function exportFor(key: string) {
  const { withTenant } = await import("../../apps/web/lib/db");
  const { exportMembersCsv } = await import("../../apps/web/lib/members/csv-export");
  return withTenant(T[key] as never, (tx) =>
    exportMembersCsv(tx, new Date("2026-12-28T00:00:00Z")),
  );
}

describe("T-149 members CSV export", () => {
  dbIt("50 members: 200, csv headers, header row plus 50 rows, formula neutralised", async () => {
    const res = await exportFor("fifty");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-disposition") ?? "").toMatch(
      /filename="members-progress-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const text = await res.text();
    const lines = text
      .replace(/^\uFEFF/, "")
      .trimEnd()
      .split("\r\n");
    expect(lines[0]).toBe("Email,Role,Status,Last active");
    expect(lines).toHaveLength(51);
    expect(text).toContain(`"'=cmd+x-${suffix}@example.test"`);
  });

  dbIt(
    "2000 members: 200 within 5 s",
    async () => {
      const t0 = Date.now();
      const res = await exportFor("full");
      expect(res.status).toBe(200);
      expect((await res.text()).trimEnd().split("\r\n")).toHaveLength(2001);
      expect(Date.now() - t0).toBeLessThan(5000);
    },
    10_000,
  );

  dbIt("2001 members: 413 and no rows", async () => {
    const res = await exportFor("over");
    expect(res.status).toBe(413);
    const body = await res.text();
    expect(body).toBe("Too many members to export. Contact support.");
    expect(body).not.toContain("example.test");
  });

  dbIt("another tenant's admin exports only that tenant's rows", async () => {
    const text = await (await exportFor("other")).text();
    expect(text.trimEnd().split("\r\n")).toHaveLength(4);
    expect(text).toContain("other-1-");
    expect(text).not.toMatch(/fifty-|full-|over-/);
  });
});
