// Demo tenant seed (T-139). SYNTHETIC ONLY, local or demo databases; never run against production.
// Creates the demo company through the same provisioning code as scripts/tenant.ts (createTenant, runtime role,
// withTenant), then tops up members, invitations, path assignments and progress. Idempotent by natural keys
// (emails, tenant slug, unique constraints). Sends no mail: the provisioning mailer is a no-op. Prints only counts.
import { sql, type SQL } from "drizzle-orm";
import { parseTenantId, withTenant } from "../db";
import { rowsOf } from "../db/identity-exec";
import { lookupTenantIdBySlug } from "../db/identity";
import { insertInvitation } from "../identity/invite-store";
import { isProdLike, type CliIo } from "./cli";
import { createTenant, type ProvisionDeps } from "./provision";

/** "demo" itself is a reserved slug, so the demo company is demo-co. */
export const DEMO_SLUG = "demo-co";
export const DEMO_NAME = "Demo Company (synthetic)";
/** Fixed id: reruns and --reset address exactly this tenant, never another one that happens to share a slug. */
export const DEMO_TENANT_ID = "d3a0de00-0000-4000-8000-000000000139";
export const DEMO_DOMAIN = "example.test";

const em = (local: string) => `${local}${String.fromCharCode(64)}${DEMO_DOMAIN}`;
export const DEMO_ADMIN = em("demo-admin");
export const DEMO_LEARNERS = [
  "ada",
  "grace",
  "linus",
  "margaret",
  "dennis",
  "barbara",
  "ken",
  "radia",
].map((n) => em(`demo-${n}`));
/** Deactivated member (shows that state in the UI). */
export const DEMO_DEACTIVATED = em("demo-former");
export const DEMO_PENDING = [em("demo-invitee-1"), em("demo-invitee-2")];
export const DEMO_EMAILS: readonly string[] = [
  DEMO_ADMIN,
  ...DEMO_LEARNERS,
  DEMO_DEACTIVATED,
  ...DEMO_PENDING,
];

const USAGE = "usage: tsx scripts/seed-demo-tenant.ts [--reset]";

export interface DemoSeedDeps {
  env: Record<string, string | undefined>;
  now(): Date;
  /** Throws if the connected role is superuser, BYPASSRLS or owner. */
  assertRole(): Promise<void>;
}

/** Null when allowed; otherwise the refusal message. No override flag exists on purpose. */
export function demoGuard(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production")
    return "refused: NODE_ENV or VERCEL_ENV is production; the demo seed is synthetic and local only";
  if (!env.DATABASE_URL_RUNTIME) return "DATABASE_URL_RUNTIME is not set";
  if (isProdLike(env)) return "refused: database host is not local; the demo seed never runs there";
  return null;
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];
// tenant-raw: the one raw call site; every statement names tenant_id explicitly and RLS applies on tenant tables
const run = (tx: Tx, q: SQL) => tx.raw.execute(q);
const id = (r: Record<string, unknown> | undefined) => String(r?.id ?? "");

async function upsertUser(tx: Tx, email: string): Promise<string> {
  await run(tx, sql`INSERT INTO users (email) VALUES (${email}) ON CONFLICT (email) DO NOTHING`);
  return id(rowsOf(await run(tx, sql`SELECT id FROM users WHERE email = ${email}`))[0]);
}

async function upsertMember(
  tx: Tx,
  t: string,
  userId: string,
  role: "learner" | "tenant_admin",
  status: "active" | "deactivated",
  now: Date,
): Promise<string> {
  await run(
    tx,
    sql`
    INSERT INTO memberships (tenant_id, user_id, role, status, deactivated_at)
    VALUES (${t}::uuid, ${userId}::uuid, ${role}::membership_role, ${status}::membership_status,
      ${status === "deactivated" ? now : null}::timestamptz)
    ON CONFLICT (tenant_id, user_id) DO NOTHING`,
  );
  return id(
    rowsOf(
      await run(
        tx,
        sql`SELECT id FROM memberships WHERE tenant_id = ${t}::uuid AND user_id = ${userId}::uuid`,
      ),
    )[0],
  );
}

export async function seedDemo(deps: DemoSeedDeps): Promise<Record<string, number>> {
  const now = deps.now();
  const provision: ProvisionDeps = {
    now: deps.now,
    newId: () => DEMO_TENANT_ID,
    appOrigin: "http://localhost:3000",
    // No real mail, ever: the first-admin invitation email is dropped.
    mailer: { send: async () => undefined },
  };
  const existing = await lookupTenantIdBySlug(DEMO_SLUG);
  if (existing && existing !== DEMO_TENANT_ID)
    throw new Error("slug demo-co belongs to another tenant; refusing to touch it");
  if (!existing)
    await createTenant(provision, { slug: DEMO_SLUG, name: DEMO_NAME, adminEmail: DEMO_ADMIN });
  const tenantId = parseTenantId(DEMO_TENANT_ID);

  return withTenant(tenantId, async (tx) => {
    const adminUser = await upsertUser(tx, DEMO_ADMIN);
    const adminMembership = await upsertMember(
      tx,
      tenantId,
      adminUser,
      "tenant_admin",
      "active",
      now,
    );
    await run(
      tx,
      sql`UPDATE invitations SET used_at = ${now}::timestamptz WHERE tenant_id = ${tenantId}::uuid AND email = ${DEMO_ADMIN} AND used_at IS NULL`,
    );
    const learners: string[] = [];
    for (const email of DEMO_LEARNERS)
      learners.push(
        await upsertMember(tx, tenantId, await upsertUser(tx, email), "learner", "active", now),
      );
    await upsertMember(
      tx,
      tenantId,
      await upsertUser(tx, DEMO_DEACTIVATED),
      "learner",
      "deactivated",
      now,
    );
    for (const email of DEMO_PENDING) {
      await upsertUser(tx, email);
      const open = rowsOf(
        await run(
          tx,
          sql`SELECT 1 FROM invitations WHERE tenant_id = ${tenantId}::uuid AND email = ${email} AND used_at IS NULL`,
        ),
      );
      if (open.length === 0)
        await insertInvitation(tx, { tenantId, email, role: "learner", invitedBy: adminUser, now });
    }

    // Global catalog (read-only to the runtime role). Empty catalog: members and invitations only.
    const roleIds = rowsOf(await run(tx, sql`SELECT id FROM roles ORDER BY id LIMIT 3`)).map(id);
    const topicIds = rowsOf(await run(tx, sql`SELECT id FROM topics ORDER BY id LIMIT 8`)).map(id);
    if (roleIds.length >= 2) {
      for (const [from, to] of [
        [roleIds[0], roleIds[1]],
        ...(roleIds[2] ? [[roleIds[1], roleIds[2]]] : []),
      ] as [string, string][]) {
        await run(
          tx,
          sql`
          INSERT INTO path_assignments (tenant_id, from_role, to_role, assigned_by_membership_id)
          VALUES (${tenantId}::uuid, ${from}, ${to}, ${adminMembership}::uuid)
          ON CONFLICT (tenant_id, from_role, to_role) DO NOTHING`,
        );
      }
    }
    for (const [i, m] of learners.entries()) {
      for (const [j, topic] of topicIds.slice(0, (i % 5) + 1).entries()) {
        const state = j % 2 === 0 ? "done" : "opened";
        await run(
          tx,
          sql`
          INSERT INTO progress (tenant_id, membership_id, topic_id, state)
          VALUES (${tenantId}::uuid, ${m}::uuid, ${topic}, ${state}::progress_state)
          ON CONFLICT (membership_id, topic_id) DO NOTHING`,
        );
      }
    }
    return counts(tx, tenantId);
  });
}

async function counts(tx: Tx, t: string): Promise<Record<string, number>> {
  const r =
    rowsOf(
      await run(
        tx,
        sql`SELECT
      (SELECT count(*) FROM memberships WHERE tenant_id = ${t}::uuid)::int AS memberships,
      (SELECT count(*) FROM invitations WHERE tenant_id = ${t}::uuid AND used_at IS NULL)::int AS pending_invitations,
      (SELECT count(*) FROM path_assignments WHERE tenant_id = ${t}::uuid)::int AS path_assignments,
      (SELECT count(*) FROM progress WHERE tenant_id = ${t}::uuid)::int AS progress`,
      ),
    )[0] ?? {};
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)]));
}

/** Removes only the demo tenant (by fixed id) and the demo users that belong nowhere else. */
export async function resetDemo(): Promise<boolean> {
  const existing = await lookupTenantIdBySlug(DEMO_SLUG);
  if (!existing) return false;
  if (existing !== DEMO_TENANT_ID)
    throw new Error("slug demo-co belongs to another tenant; refusing to touch it");
  const t = parseTenantId(DEMO_TENANT_ID);
  await withTenant(t, async (tx) => {
    for (const q of [
      sql`DELETE FROM sessions WHERE tenant_id = ${t}::uuid`,
      sql`DELETE FROM progress WHERE tenant_id = ${t}::uuid`,
      sql`DELETE FROM path_assignments WHERE tenant_id = ${t}::uuid`,
      sql`DELETE FROM invitations WHERE tenant_id = ${t}::uuid`,
      sql`DELETE FROM memberships WHERE tenant_id = ${t}::uuid`,
    ])
      await run(tx, q);
    await run(tx, sql`DELETE FROM tenant_slugs WHERE tenant_id = ${t}::uuid`);
    await run(tx, sql`DELETE FROM organisations WHERE id = ${t}::uuid`);
    await run(
      tx,
      sql`
      DELETE FROM users u WHERE u.email IN (${sql.join(
        DEMO_EMAILS.map((e) => sql`${e}`),
        sql`, `,
      )})
        AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM invitations i WHERE i.invited_by = u.id OR i.email = u.email)`,
    );
  });
  return true;
}

export async function runDemoSeed(argv: string[], io: CliIo, deps: DemoSeedDeps): Promise<number> {
  const reset = argv.includes("--reset");
  if (argv.some((a) => a !== "--reset")) {
    io.err(USAGE);
    return 1;
  }
  const refused = demoGuard(deps.env);
  if (refused) {
    io.err(refused);
    return 1;
  }
  try {
    await deps.assertRole();
    if (reset) {
      io.out(
        (await resetDemo()) ? `${DEMO_SLUG}: demo rows removed` : `${DEMO_SLUG}: nothing to remove`,
      );
      return 0;
    }
    const c = await seedDemo(deps);
    io.out(
      `${DEMO_SLUG}: ${Object.entries(c)
        .map(([k, v]) => `${k}=${v}`)
        .join(" ")}`,
    );
    return 0;
  } catch (e) {
    io.err(`failed (class: ${e instanceof Error ? e.name : "UnknownError"})`);
    return 1;
  }
}
