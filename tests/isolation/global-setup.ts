// T-131: creates a scratch database and a throwaway non-bypass runtime role for the isolation suite, and removes
// both afterwards. The CI user is a superuser (bypasses RLS), so the suite never connects as it for behaviour tests.
// The role password is random per run, held in memory and handed to workers via vitest provide; never written.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    isoAvailable: boolean;
    isoOwnerUrl: string;
    isoRuntimeUrl: string;
    isoDb: string;
  }
}

const ADMIN_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function urlFor(db: string, user?: string, password?: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${db}`;
  if (user) u.username = user;
  if (password) u.password = password;
  return u.toString();
}

function pool(url: string, max = 2): pg.Pool {
  const p = new pg.Pool({ connectionString: url, max, connectionTimeoutMillis: 2_000 });
  p.on("error", () => undefined);
  return p;
}

async function reachable(): Promise<boolean> {
  const p = pool(ADMIN_URL, 1);
  try {
    await p.query("select 1");
    return true;
  } catch {
    return false;
  } finally {
    await p.end().catch(() => undefined);
  }
}

async function applyMigrations(p: pg.Pool): Promise<void> {
  const dir = join(process.cwd(), "apps/web/db/migrations");
  const ups = readdirSync(dir)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
  for (const f of ups) {
    for (const stmt of readFileSync(join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (stmt.trim()) await p.query(stmt);
    }
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const deadline = Date.now() + 30_000;
  let ok = await reachable();
  while (!ok && Date.now() < deadline) {
    await sleep(1_000);
    ok = await reachable();
  }
  if (!ok && process.env.CI) {
    throw new Error("Test Postgres unreachable after 30s and CI is set (isolation suite).");
  }
  project.provide("isoAvailable", ok);
  project.provide("isoOwnerUrl", "");
  project.provide("isoRuntimeUrl", "");
  project.provide("isoDb", "");
  if (!ok) {
    console.warn(
      "[isolation] Test Postgres unreachable: isolation tests SKIPPED. Run `pnpm db:test:up`.",
    );
    return async () => undefined;
  }

  const suffix = randomBytes(5).toString("hex");
  const db = `laf_iso_${suffix}`;
  const role = `laf_iso_rt_${suffix}`;
  const password = randomBytes(18).toString("hex");
  const admin = pool(ADMIN_URL);
  const owner = { current: undefined as pg.Pool | undefined };
  const cleanup = async (): Promise<void> => {
    await owner.current?.end().catch(() => undefined);
    owner.current = undefined;
    // No FORCE: a lingering connection is a leak to fix, not to kill. Retry briefly instead.
    for (let i = 0; i < 10; i++) {
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${db}`);
        break;
      } catch (e) {
        if (i === 9) throw e;
        await sleep(300);
      }
    }
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  };

  try {
    await admin.query(`CREATE DATABASE ${db}`);
    owner.current = pool(urlFor(db), 4);
    await applyMigrations(owner.current);
    await admin.query(
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${password}'`,
    );
    await admin.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
    // ADR-0021 s3: DML only, no TRUNCATE, no DDL, no CREATE.
    for (const stmt of [
      `REVOKE ALL ON SCHEMA public FROM ${role}`,
      `GRANT USAGE ON SCHEMA public TO ${role}`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`,
    ]) {
      await owner.current.query(stmt);
    }
    // T-132: the real 0005 SQL (guarded on laf_runtime) re-targeted at the scratch role, after the blanket T-130 grants.
    const grants = readFileSync(
      join(process.cwd(), "apps/web/db/migrations/0005_runtime_grants.sql"),
      "utf8",
    );
    if (!grants.includes("laf_runtime")) throw new Error("0005 no longer names laf_runtime");
    await owner.current.query(
      grants.replaceAll("'laf_runtime'", `'${role}'`).replaceAll("laf_runtime", role),
    );
    // T-152: the guarded tail of 0010 (organisations UPDATE narrowed to the branding columns), same re-targeting.
    const branding = readFileSync(
      join(process.cwd(), "apps/web/db/migrations/0010_t152_branding.sql"),
      "utf8",
    );
    const tail = branding.split("--> statement-breakpoint").find((s) => s.includes("laf_runtime"));
    if (!tail) throw new Error("0010 no longer names laf_runtime");
    await owner.current.query(
      tail.replaceAll("'laf_runtime'", `'${role}'`).replaceAll("laf_runtime", role),
    );
  } catch (e) {
    await cleanup().catch(() => undefined);
    throw e;
  }

  project.provide("isoOwnerUrl", urlFor(db));
  // ISOLATION_RUNTIME_URL lets a human prove the guard: pointing it at a superuser/BYPASSRLS role must fail the suite.
  project.provide("isoRuntimeUrl", process.env.ISOLATION_RUNTIME_URL ?? urlFor(db, role, password));
  project.provide("isoDb", db);
  return cleanup;
}
