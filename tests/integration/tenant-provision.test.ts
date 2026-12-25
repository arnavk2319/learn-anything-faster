// T-138: tenant provisioning against the local Postgres as a non-bypass laf_runtime member role. Scratch database
// per run; the role password is generated and never written anywhere. Mail is an in-memory fake (Mailpit not needed).
import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isDbAvailable } from "./harness";

const AVAILABLE = isDbAvailable();
if (!AVAILABLE)
  console.warn("[tenant-provision] local Postgres unavailable: SKIPPED (pnpm db:test:up)");

const OWNER_URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const suffix = randomBytes(5).toString("hex");
const DB = `laf_t138_${suffix}`;
const ROLE = `laf_t138_${suffix}`;
const ROLE_PW = randomBytes(18).toString("hex");
const ORIGIN = "http://localhost:3000";
const mail = (u: string) => `${u}${String.fromCharCode(64)}example.test`.toLowerCase();
const PLATFORM = mail(`platform-${suffix}`);
const CODE = 123456;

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

interface RunOpts {
  failMail?: boolean;
  wrongCode?: boolean;
  tty?: boolean;
  afterOrgInsert?: () => void;
  seen?: string[];
}

async function run(argv: string[], opts: RunOpts = {}) {
  const [{ runCli }, { assertRuntimeRole }, pool] = await Promise.all([
    import("../../apps/web/lib/tenant/cli"),
    import("../../apps/web/lib/db/assert-runtime-role"),
    import("../../apps/web/lib/db/pool"),
  ]);
  const out: string[] = [];
  const err: string[] = [];
  const mails: { to: string[]; subject: string; text: string }[] = [];
  const codeMails: string[] = [];
  const accessed: string[] = opts.seen ?? [];
  const base: Record<string, string | undefined> = {
    DATABASE_URL_RUNTIME: RUNTIME_URL(),
    PLATFORM_ADMIN_EMAIL: PLATFORM,
    APP_ORIGIN: ORIGIN,
  };
  const env = new Proxy(base, { get: (t, k) => (accessed.push(String(k)), t[k as string]) });
  const code = await runCli(
    argv,
    { out: (s) => void out.push(s), err: (s) => void err.push(s) },
    {
      env,
      provision: {
        now: () => new Date(),
        newId: () => crypto.randomUUID(),
        appOrigin: ORIGIN,
        mailer: {
          send: async (m) => {
            if (opts.failMail)
              throw Object.assign(new Error("smtp down host-secret-xyz"), { name: "SmtpDown" });
            mails.push(m);
          },
        },
        ...(opts.afterOrgInsert ? { afterOrgInsert: opts.afterOrgInsert } : {}),
      },
      proof: {
        isTTY: opts.tty !== false,
        now: () => new Date(),
        random: () => CODE,
        mailer: { send: async (m) => void codeMails.push(m.text) },
        readLine: async () => (opts.wrongCode ? "000000" : String(CODE)),
      },
      assertRole: async () => assertRuntimeRole(await pool.getRuntimeHandle()),
    },
  );
  return { code, out, err, mails, codeMails, text: [...out, ...err].join("\n") };
}

const create = (slug: string, adminEmail: string, name = "Acme Co") => [
  "create",
  "--slug",
  slug,
  "--name",
  name,
  "--admin-email",
  adminEmail,
];
const tokenFrom = (text: string) => /#t=([A-Za-z0-9_-]{43})/.exec(text)![1]!;
const counts = () =>
  one(
    "select (select count(*) from organisations)::int o, (select count(*) from invitations)::int i, (select count(*) from tenant_slugs)::int s",
  );

describe.skipIf(!AVAILABLE)("tenant provisioning", () => {
  it("creates organisation, slug row, one pending tenant_admin invitation and one mail", async () => {
    const slug = `acme-${suffix}`;
    const adminEmail = mail(`first-${suffix}`);
    const r = await run(create(slug, adminEmail));
    expect(r.code).toBe(0);
    expect(r.codeMails).toHaveLength(1);
    expect(r.mails).toHaveLength(1);
    expect(r.mails[0]!.to).toEqual([adminEmail]);
    expect(r.mails[0]!.text).toMatch(new RegExp(`${ORIGIN}/t/${slug}/invite#t=[A-Za-z0-9_-]{43}`));
    const orgs = await one("select * from organisations where slug = $1", [slug]);
    expect(orgs).toHaveLength(1);
    expect(orgs[0].status).toBe("active");
    const ts = await one("select * from tenant_slugs where slug = $1", [slug]);
    expect(ts[0].tenant_id).toBe(orgs[0].id);
    const inv = await one(
      "select i.*, u.email as inviter from invitations i join users u on u.id = i.invited_by where i.tenant_id = $1",
      [orgs[0].id],
    );
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({
      role: "tenant_admin",
      email: adminEmail,
      used_at: null,
      inviter: adminEmail,
    });
    const days =
      (new Date(inv[0].expires_at).getTime() - new Date(inv[0].created_at).getTime()) / 864e5;
    expect(days).toBeCloseTo(7, 3);
    // output never carries secrets
    const token = tokenFrom(r.mails[0]!.text);
    for (const s of [token, "#t=", "postgres://", ROLE_PW, String(CODE)])
      expect(r.text).not.toContain(s);
    expect(r.text).toContain(`invitation sent to ${adminEmail}`);
  });

  it("first admin redeems via the T-134 accept path; suspend and resume enforce on sessions", async () => {
    const slug = `redeem-${suffix}`;
    const adminEmail = mail(`redeemer-${suffix}`);
    const r = await run(create(slug, adminEmail));
    const token = tokenFrom(r.mails[0]!.text);
    const [{ acceptInvitationTx }, { hashToken }, { createSessionProvider }, { cookieName }] =
      await Promise.all([
        import("../../apps/web/lib/identity/invitations"),
        import("../../apps/web/lib/identity/tokens"),
        import("../../apps/web/lib/identity/session-provider"),
        import("../../apps/web/lib/identity/cookie"),
      ]);
    const tenantId = (await one("select id from organisations where slug = $1", [slug]))[0].id;
    const hit = await acceptInvitationTx(tenantId, hashToken(token), new Date());
    expect(hit).not.toBeNull();
    expect(
      await one("select role, status from memberships where tenant_id = $1", [tenantId]),
    ).toEqual([{ role: "tenant_admin", status: "active" }]);
    const provider = createSessionProvider({ dev: true });
    const req = () =>
      new Request(`${ORIGIN}/t/${slug}`, {
        headers: { cookie: `${cookieName(slug, true)}=${hit!.token}` },
      });
    expect(await provider.get(req())).not.toBeNull();

    const s = await run(["suspend", "--slug", slug]);
    expect(s.code).toBe(0);
    expect(await provider.get(req())).toBeNull();
    const { dbLinkStore, dbVerifyOps } = await import("../../apps/web/lib/identity/login-link");
    expect(await dbLinkStore.findActiveMember(tenantId, adminEmail)).toBeNull();
    expect(
      await dbVerifyOps.openSession({
        tenantId,
        membershipId: hit!.membershipId,
        userId: hit!.userId,
        now: new Date(),
      }),
    ).toBeNull();
    const inv2 = await run(["invite", "--slug", slug, "--admin-email", mail(`later-${suffix}`)]);
    expect(inv2.code).toBe(0);
    const t2 = tokenFrom(inv2.mails[0]!.text);
    expect(await acceptInvitationTx(tenantId, hashToken(t2), new Date())).toBeNull();

    const rs = await run(["resume", "--slug", slug]);
    expect(rs.code).toBe(0);
    expect(await provider.get(req())).not.toBeNull();
    expect(await acceptInvitationTx(tenantId, hashToken(t2), new Date())).not.toBeNull();
    expect(
      await one("select count(*)::int n from organisations where status = 'suspended'"),
    ).toEqual([{ n: 0 }]);
  });

  it("same slug again exits 2 and creates nothing; parallel runs: one wins", async () => {
    const slug = `dup-${suffix}`;
    expect((await run(create(slug, mail(`d1-${suffix}`)))).code).toBe(0);
    const before = await counts();
    const again = await run(create(slug, mail(`d2-${suffix}`)));
    expect(again.code).toBe(2);
    expect(again.err.join()).toContain(`already exists: ${slug}`);
    expect(again.mails).toHaveLength(0);
    expect(await counts()).toEqual(before);

    const pslug = `par-${suffix}`;
    const rs = await Promise.all([
      run(create(pslug, mail(`p1-${suffix}`))),
      run(create(pslug, mail(`p2-${suffix}`))),
    ]);
    expect(rs.map((x) => x.code).sort()).toEqual([0, 2]);
    expect(await one("select count(*)::int n from organisations where slug = $1", [pslug])).toEqual(
      [{ n: 1 }],
    );
  });

  it("mail failure exits 3 keeping tenant and invitation; invite replaces the token", async () => {
    const slug = `mailfail-${suffix}`;
    const adminEmail = mail(`mf-${suffix}`);
    const r = await run(create(slug, adminEmail), { failMail: true });
    expect(r.code).toBe(3);
    expect(r.text).toContain("SmtpDown");
    expect(r.text).not.toContain("host-secret-xyz");
    const id = (await one("select id from organisations where slug = $1", [slug]))[0].id;
    const h1 = (await one("select token_hash from invitations where tenant_id = $1", [id]))[0]
      .token_hash;
    const re = await run(["invite", "--slug", slug, "--admin-email", adminEmail]);
    expect(re.code).toBe(0);
    expect(re.mails).toHaveLength(1);
    const rows = await one("select token_hash from invitations where tenant_id = $1", [id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(h1);
    expect(
      (await run(["invite", "--slug", `nope-${suffix}`, "--admin-email", adminEmail])).code,
    ).toBe(1);
  });

  it("rolls back everything when a step fails after the organisation insert", async () => {
    const slug = `rb-${suffix}`;
    const r = await run(create(slug, mail(`rb-${suffix}`)), {
      afterOrgInsert: () => {
        throw Object.assign(new Error("boom"), { name: "InjectedError" });
      },
    });
    expect(r.code).toBe(1);
    expect(r.text).toContain("InjectedError");
    expect(
      await one(
        "select (select count(*) from organisations where slug = $1)::int o, (select count(*) from tenant_slugs where slug = $1)::int s",
        [slug],
      ),
    ).toEqual([{ o: 0, s: 0 }]);
  });

  it("invariant: every organisation slug equals its tenant_slugs slug", async () => {
    expect(
      await one(
        "select count(*)::int n from organisations o left join tenant_slugs s on s.tenant_id = o.id where s.slug is distinct from o.slug",
      ),
    ).toEqual([{ n: 0 }]);
  });

  it("rejects reserved and malformed slugs with a clear message and no email", async () => {
    const r = await run(create("admin", mail("x")));
    expect(r.code).toBe(1);
    expect(r.err.join()).toContain('slug "admin" is reserved');
    expect(r.codeMails).toHaveLength(0);
    expect((await run(create("Bad Slug", mail("x")))).code).toBe(1);
  });

  it("identity: wrong code, no TTY and a platform email that is a member all exit 4 and write nothing", async () => {
    const before = await counts();
    const slug = `ident-${suffix}`;
    expect((await run(create(slug, mail(`i-${suffix}`)), { wrongCode: true })).code).toBe(4);
    const noTty = await run(create(slug, mail(`i-${suffix}`)), { tty: false });
    expect(noTty.code).toBe(4);
    expect(noTty.codeMails).toHaveLength(0);
    expect((await run(create(slug, PLATFORM))).code).toBe(4);
    expect(await counts()).toEqual(before);

    const target = `member-${suffix}`;
    await run(create(target, mail(`tm-${suffix}`)));
    const tid = (await one("select id from organisations where slug = $1", [target]))[0].id;
    const u = (await one("insert into users (email) values ($1) returning id", [PLATFORM]))[0].id;
    await owner.query(
      "insert into memberships (tenant_id, user_id, status) values ($1, $2, 'active')",
      [tid, u],
    );
    expect((await run(["suspend", "--slug", target])).code).toBe(4);
    expect(await one("select status from organisations where id = $1", [tid])).toEqual([
      { status: "active" },
    ]);
  });

  it("runs as the non-bypass runtime role and never reads the owner connection strings", async () => {
    const flags = await one("select rolsuper, rolbypassrls from pg_roles where rolname = $1", [
      ROLE,
    ]);
    expect(flags).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    const seen: string[] = [];
    const r = await run(create(`role-${suffix}`, mail(`ro-${suffix}`)), { seen });
    expect(r.code).toBe(0);
    expect(seen).not.toContain("DATABASE_URL");
    expect(seen).not.toContain("DATABASE_URL_UNPOOLED");
    expect(process.env.DATABASE_URL).toBeUndefined();
    expect(process.env.DATABASE_URL_UNPOOLED).toBeUndefined();
  });

  it("no route imports the provisioning modules; v1 source never names the owner variables", () => {
    const hits = execSync(
      `grep -rlE "tenant/(provision|cli|platform-admin)" apps/web/app app 2>/dev/null || true`,
    )
      .toString()
      .trim();
    expect(hits).toBe("");
    for (const f of [
      "apps/web/lib/tenant/provision.ts",
      "apps/web/lib/tenant/cli.ts",
      "apps/web/lib/tenant/platform-admin.ts",
      "scripts/tenant.ts",
    ]) {
      const src = readFileSync(join(process.cwd(), f), "utf8");
      expect(src).not.toMatch(/DATABASE_URL_UNPOOLED/);
      expect(src).not.toMatch(/\bDATABASE_URL\b(?!_RUNTIME)/);
    }
  });
});
