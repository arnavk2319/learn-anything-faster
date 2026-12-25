// Tenant provisioning (T-138 design s3-s6). Human-run only: nothing under app/ imports this module (a test asserts it).
// Runs as the runtime role through withTenant; never reads the owner connection string. Never logs or returns a
// token, link, code or connection string: callers print only error class names.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { organisations } from "../../db/schema";
import { parseTenantId, withTenant } from "../db";
import { rowsOf } from "../db/identity-exec";
import { lookupTenantIdBySlug } from "../db/identity";
import { buildInviteMail } from "../identity/invite-mail";
import { CreateInviteBodySchema } from "../identity/invite-schemas";
import { insertInvitation } from "../identity/invite-store";
import { RESERVED_SLUGS } from "./reserved-slugs";
import { SLUG } from "./resolve";

export type ProvisionInput = { slug: string; name: string; adminEmail: string };
export type Validation = { ok: true; value: ProvisionInput } | { ok: false; message: string };

// eslint-disable-next-line no-control-regex -- the point is to reject control characters
const CONTROL = /[\u0000-\u001f\u007f]/;

export function validateSlug(slug: string): string | null {
  if (RESERVED_SLUGS.has(slug)) return `slug "${slug}" is reserved`;
  if (!SLUG.test(slug) || slug.length < 3 || slug.includes("--") || slug.endsWith("-")) {
    return "slug must be 3-39 chars, lowercase letters, digits and single hyphens, no trailing hyphen (slugs cannot be changed later)";
  }
  return null;
}

export function validateEmail(email: string): string | null {
  return CreateInviteBodySchema.shape.email.safeParse(email).success
    ? null
    : "admin email is not valid";
}

export function normaliseEmail(email: string): string {
  return CreateInviteBodySchema.shape.email.parse(email);
}

/** Pure; runs before any DB write. */
export function validateProvisionInput(raw: {
  slug?: string;
  name?: string;
  adminEmail?: string;
}): Validation {
  const slug = raw.slug ?? "";
  const bad = validateSlug(slug);
  if (bad) return { ok: false, message: bad };
  const name = (raw.name ?? "").trim();
  if (name.length < 1 || name.length > 100 || CONTROL.test(name)) {
    return { ok: false, message: "name must be 1-100 characters with no control characters" };
  }
  const emailBad = validateEmail(raw.adminEmail ?? "");
  if (emailBad) return { ok: false, message: emailBad };
  return { ok: true, value: { slug, name, adminEmail: normaliseEmail(raw.adminEmail ?? "") } };
}

export interface ProvisionDeps {
  now(): Date;
  newId(): string;
  appOrigin: string | undefined;
  mailer: { send(m: { to: string[]; subject: string; text: string }): Promise<unknown> };
  /** Test seam: throws after the organisation insert to prove the transaction rolls back. */
  afterOrgInsert?: () => void;
}

export const defaultNewId = (): string => randomUUID();

export type Outcome =
  | { kind: "created"; tenantId: string; slug: string; mailed: true }
  | { kind: "created"; tenantId: string; slug: string; mailed: false; errorClass: string }
  | { kind: "exists" }
  | { kind: "not_found" }
  | { kind: "already_member" };

const errClass = (e: unknown) => (e instanceof Error ? e.name : "UnknownError");

/** pg error code from a driver error or the drizzle wrapper around it. */
export function pgCode(e: unknown): string | undefined {
  for (let x: unknown = e, i = 0; x && typeof x === "object" && i < 4; i++) {
    const c = (x as { code?: unknown }).code;
    if (typeof c === "string") return c;
    x = (x as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Upserts the admin user (identity class) and returns the id. Same shape as T-134 accept. */
async function ensureUser(tx: Parameters<Parameters<typeof withTenant>[1]>[0], email: string) {
  // tenant-raw: users is identity class, written in the same transaction
  await tx.raw.execute(
    sql`INSERT INTO users (email) VALUES (${email}) ON CONFLICT (email) DO NOTHING`,
  );
  // tenant-raw: same transaction, read back the user id
  const u = rowsOf(await tx.raw.execute(sql`SELECT id FROM users WHERE email = ${email}`))[0];
  const id = String(u?.id ?? "");
  if (!id) throw new Error("user missing after upsert");
  return id;
}

async function sendInvite(
  deps: ProvisionDeps,
  p: { orgName: string; slug: string; token: string; email: string },
): Promise<{ ok: true } | { ok: false; errorClass: string }> {
  if (!deps.appOrigin) return { ok: false, errorClass: "AppOriginMissing" };
  const mail = buildInviteMail({
    orgName: p.orgName,
    slug: p.slug,
    token: p.token,
    origin: deps.appOrigin,
  });
  try {
    await deps.mailer.send({ to: [p.email], ...mail });
    return { ok: true };
  } catch (e) {
    return { ok: false, errorClass: errClass(e) };
  }
}

export async function createTenant(deps: ProvisionDeps, input: ProvisionInput): Promise<Outcome> {
  if (await lookupTenantIdBySlug(input.slug)) return { kind: "exists" };
  const tenantId = parseTenantId(deps.newId());
  const now = deps.now();
  let token: string;
  try {
    token = await withTenant(tenantId, async (tx) => {
      const [org] = await tx
        .insert(organisations)
        .values({ id: tenantId, slug: input.slug, name: input.name, status: "active" });
      if (!org) throw new Error("organisation missing after insert");
      deps.afterOrgInsert?.();
      // tenant-raw: tenant_slugs is identity class (no RLS); same transaction so both rows exist or neither
      await tx.raw.execute(
        sql`INSERT INTO tenant_slugs (slug, tenant_id) VALUES (${input.slug}, ${tenantId}::uuid)`,
      );
      const back = rowsOf(
        // tenant-raw: read-back of the invariant organisations.slug = tenant_slugs.slug (throws, rolling back)
        await tx.raw.execute(
          sql`SELECT slug FROM tenant_slugs WHERE tenant_id = ${tenantId}::uuid`,
        ),
      );
      if (back.length !== 1 || back[0]?.slug !== org.slug)
        throw new Error("slug invariant violated");
      const adminId = await ensureUser(tx, input.adminEmail);
      return insertInvitation(tx, {
        tenantId,
        email: input.adminEmail,
        role: "tenant_admin",
        invitedBy: adminId,
        now,
      });
    });
  } catch (e) {
    if (pgCode(e) === "23505") return { kind: "exists" };
    throw e;
  }
  // After commit, never inside the transaction.
  const sent = await sendInvite(deps, {
    orgName: input.name,
    slug: input.slug,
    token,
    email: input.adminEmail,
  });
  return sent.ok
    ? { kind: "created", tenantId, slug: input.slug, mailed: true }
    : { kind: "created", tenantId, slug: input.slug, mailed: false, errorClass: sent.errorClass };
}

/** Existing tenant: create or resend (the shared upsert replaces the old token). */
export async function inviteAdmin(
  deps: ProvisionDeps,
  input: { slug: string; adminEmail: string },
): Promise<Outcome> {
  const id = await lookupTenantIdBySlug(input.slug);
  if (!id) return { kind: "not_found" };
  const tenantId = parseTenantId(id);
  const now = deps.now();
  const r = await withTenant(tenantId, async (tx) => {
    const active = rowsOf(
      // tenant-raw: users is identity class; joined to this tenant's memberships in this transaction
      await tx.raw.execute(sql`
        SELECT 1 FROM users u JOIN memberships m ON m.user_id = u.id
        WHERE u.email = ${input.adminEmail} AND m.tenant_id = ${tenantId}::uuid AND m.status = 'active' LIMIT 1`),
    );
    if (active.length > 0) return null;
    const [org] = await tx.from(organisations);
    const adminId = await ensureUser(tx, input.adminEmail);
    const token = await insertInvitation(tx, {
      tenantId,
      email: input.adminEmail,
      role: "tenant_admin",
      invitedBy: adminId,
      now,
    });
    return { token, orgName: org?.name ?? "" };
  });
  if (!r) return { kind: "already_member" };
  const sent = await sendInvite(deps, {
    orgName: r.orgName,
    slug: input.slug,
    token: r.token,
    email: input.adminEmail,
  });
  return sent.ok
    ? { kind: "created", tenantId, slug: input.slug, mailed: true }
    : { kind: "created", tenantId, slug: input.slug, mailed: false, errorClass: sent.errorClass };
}

/** Sets status; false when the slug is unknown. Data is retained. */
export async function setTenantStatus(
  slug: string,
  status: "active" | "suspended",
): Promise<boolean> {
  const id = await lookupTenantIdBySlug(slug);
  if (!id) return false;
  const tenantId = parseTenantId(id);
  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .update(organisations)
      .set({ status })
      .where(eq(organisations.id, tenantId));
    return rows.length > 0;
  });
}

/** Count query only: true when this email is an active or invited or deactivated member of the tenant. */
export async function emailIsMember(slug: string, email: string): Promise<boolean> {
  const id = await lookupTenantIdBySlug(slug);
  if (!id) return false;
  const tenantId = parseTenantId(id);
  return withTenant(tenantId, async (tx) => {
    const r = rowsOf(
      // tenant-raw: users is identity class; count only, no member data leaves the transaction
      await tx.raw.execute(sql`
        SELECT count(*)::int AS n FROM users u JOIN memberships m ON m.user_id = u.id
        WHERE u.email = ${email} AND m.tenant_id = ${tenantId}::uuid`),
    );
    return Number(r[0]?.n ?? 0) > 0;
  });
}
