// T-157: two (plus one empty) synthetic tenants for e2e/learner.spec.ts. Local test database only, written as the
// table owner (DATABASE_URL_TEST). Sign-in artefacts are real rows: login_tokens for the emailed-link flow and
// sessions for tests that start already signed in. No product code path is bypassed or added.
import pg from "pg";
import { generateToken } from "../../apps/web/lib/identity/tokens.ts";
import { seedRoadmapFixture } from "./seed-roadmap.ts";

export const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
/** Local, non-secret login role that playwright.config.ts hands to the dev server as DATABASE_URL_RUNTIME. */
export const E2E_RUNTIME_ROLE = "laf_e2e_runtime";
export const E2E_RUNTIME_PASSWORD = "laf_e2e_runtime"; // gitleaks:allow local-only default, same as the compose defaults

const em = (n: string) => `${n}${String.fromCharCode(64)}example.test`;
export const ID = {
  alpha: "e2e00157-0000-4000-8000-00000000000a",
  bravo: "e2e00157-0000-4000-8000-00000000000b",
  empty: "e2e00157-0000-4000-8000-00000000000c",
};
export const SLUG = { alpha: "e2e-alpha", bravo: "e2e-bravo", empty: "e2e-empty" };
export const ORG = {
  alpha: "Zebrafield Alpha Holdings",
  bravo: "Bravo Labs Incorporated",
  empty: "Quietfield Empty Company",
};
export type Who = "adminA" | "ada" | "pia" | "bob" | "eve";
const PEOPLE: Record<
  Who,
  { email: string; tenant: keyof typeof ID; role: "learner" | "tenant_admin"; paused?: boolean }
> = {
  adminA: { email: em("e2e-admin-a"), tenant: "alpha", role: "tenant_admin" },
  ada: { email: em("e2e-ada"), tenant: "alpha", role: "learner" },
  pia: { email: em("e2e-pia"), tenant: "alpha", role: "learner", paused: true },
  bob: { email: em("e2e-bob"), tenant: "bravo", role: "learner" },
  eve: { email: em("e2e-eve"), tenant: "empty", role: "learner" },
};
const EMAILS = Object.values(PEOPLE).map((p) => p.email);

let pool: pg.Pool | undefined;
const db = () => (pool ??= new pg.Pool({ connectionString: OWNER_URL, max: 3 }));
export async function closeWorld(): Promise<void> {
  await pool?.end();
  pool = undefined;
}

export async function ensureSchemaAndRole(): Promise<void> {
  await seedRoadmapFixture(); // applies migrations when absent, then the dev / dev2 / ml-dev catalog
  const c = db();
  await c.query(
    `DO $$ BEGIN
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
         CREATE ROLE laf_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
       END IF;
       IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${E2E_RUNTIME_ROLE}') THEN
         CREATE ROLE ${E2E_RUNTIME_ROLE} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION
           PASSWORD '${E2E_RUNTIME_PASSWORD}' IN ROLE laf_runtime;
       END IF;
     EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`,
  );
  for (const s of [
    `GRANT USAGE ON SCHEMA public TO ${E2E_RUNTIME_ROLE}`,
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${E2E_RUNTIME_ROLE}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${E2E_RUNTIME_ROLE}`,
  ])
    await c.query(s);
}

async function wipe(): Promise<void> {
  const c = db();
  const ids = Object.values(ID);
  for (const t of ["sessions", "login_tokens", "progress", "path_assignments", "invitations"])
    await c.query(`DELETE FROM ${t} WHERE tenant_id = ANY($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM memberships WHERE tenant_id = ANY($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM tenant_slugs WHERE tenant_id = ANY($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM organisations WHERE id = ANY($1::uuid[])`, [ids]);
  await c.query(`DELETE FROM users WHERE email = ANY($1::text[])`, [EMAILS]);
}

/** Idempotent: wipes and recreates the three tenants, so two runs in a row start from identical rows. */
export async function seedLearnerWorld(): Promise<void> {
  await ensureSchemaAndRole();
  await wipe();
  const c = db();
  for (const k of ["alpha", "bravo", "empty"] as const) {
    await c.query(`INSERT INTO organisations (id, slug, name) VALUES ($1, $2, $3)`, [
      ID[k],
      SLUG[k],
      ORG[k],
    ]);
    await c.query(`INSERT INTO tenant_slugs (slug, tenant_id) VALUES ($1, $2)`, [SLUG[k], ID[k]]);
  }
  for (const p of Object.values(PEOPLE)) {
    await c.query(`INSERT INTO users (email) VALUES ($1)`, [p.email]);
    await c.query(
      `INSERT INTO memberships (tenant_id, user_id, role, status, deactivated_at)
       SELECT $1, id, $3::membership_role, $4::membership_status, CASE WHEN $4 = 'deactivated' THEN now() END
       FROM users WHERE email = $2`,
      [ID[p.tenant], p.email, p.role, p.paused ? "deactivated" : "active"],
    );
  }
  const admin = await membershipId("adminA");
  const bobAdmin = await membershipId("bob"); // tenant B has no admin; a learner row satisfies the FK for the assigner
  for (const [t, from, to, by] of [
    [ID.alpha, "dev", "ml-dev", admin],
    [ID.alpha, "dev2", "ml-dev", admin],
    [ID.bravo, "dev2", "ml-dev", bobAdmin],
  ] as const)
    await c.query(
      `INSERT INTO path_assignments (tenant_id, from_role, to_role, assigned_by_membership_id) VALUES ($1,$2,$3,$4)`,
      [t, from, to, by],
    );
  await resetProgress();
}

/** Baseline: Ada has finished Algebra (the only dev -> ml-dev topic below Stats). Bob has finished Stats in B. */
export async function resetProgress(): Promise<void> {
  const c = db();
  await c.query(`DELETE FROM progress WHERE tenant_id = ANY($1::uuid[])`, [Object.values(ID)]);
  for (const [who, topic] of [
    ["ada", "algebra"],
    ["bob", "stats"],
  ] as const)
    await c.query(
      `INSERT INTO progress (tenant_id, membership_id, topic_id, state) VALUES ($1,$2,$3,'done')`,
      [ID[PEOPLE[who].tenant], await membershipId(who), topic],
    );
}

export async function membershipId(who: Who): Promise<string> {
  const r = await db().query(
    `SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.tenant_id = $2`,
    [PEOPLE[who].email, ID[PEOPLE[who].tenant]],
  );
  return String(r.rows[0].id);
}

export const slugOf = (who: Who) => SLUG[PEOPLE[who].tenant];
export const dbProgress = async (who: Who) =>
  (
    await db().query(
      `SELECT topic_id, state FROM progress WHERE membership_id = $1 ORDER BY topic_id`,
      [await membershipId(who)],
    )
  ).rows as { topic_id: string; state: string }[];

async function memberRow(who: Who) {
  const r = await db().query(
    `SELECT m.id, m.user_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.tenant_id = $2`,
    [PEOPLE[who].email, ID[PEOPLE[who].tenant]],
  );
  return { membership: String(r.rows[0].id), user: String(r.rows[0].user_id) };
}

/** An unused emailed-link token for the real verify page. Only the sha256 is stored, like the product. */
export async function issueLoginToken(who: Who): Promise<string> {
  const { token, hash } = generateToken();
  const m = await memberRow(who);
  await db().query(
    `INSERT INTO login_tokens (token_hash, tenant_id, membership_id, user_id, expires_at)
     VALUES ($1,$2,$3,$4, now() + interval '15 minutes')`,
    [hash, ID[PEOPLE[who].tenant], m.membership, m.user],
  );
  return token;
}

/** A live session row; returns the cookie (dev cookie name, as in isDevCookieMode) to put in the browser. */
export async function issueSession(who: Who, cookieSlug?: string, expired = false) {
  const { token, hash } = generateToken();
  const m = await memberRow(who);
  await db().query(
    `INSERT INTO sessions (token_hash, tenant_id, membership_id, user_id, created_at, expires_at, idle_expires_at)
     VALUES ($1,$2,$3,$4, now() - interval '2 days', now() + $5::interval, now() + $5::interval)`,
    [hash, ID[PEOPLE[who].tenant], m.membership, m.user, expired ? "-1 hour" : "1 day"],
  );
  return {
    name: `laf-${cookieSlug ?? slugOf(who)}`,
    value: token,
    domain: "localhost",
    path: "/",
    httpOnly: true,
    sameSite: "Lax" as const,
  };
}

/** Clears the per-IP verify limiter so repeated local runs never hit the hourly cap. */
export async function clearAuthLimits(): Promise<void> {
  // Limiter keys are sha256 hashes (rate-limit-db.ts), so a LIKE on the action prefix never matched and the
  // 30/hour verify limit accumulated across runs. Local test database only; the table holds nothing else of value.
  await db().query(`DELETE FROM rate_limits`);
}
