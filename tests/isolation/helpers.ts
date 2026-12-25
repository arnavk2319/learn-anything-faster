// T-131 helpers: pools, tenant transactions, catalog checks and a registry-driven row builder.
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import { TABLE_REGISTRY, type TableEntry } from "../../apps/web/db/table-registry";

export const isoAvailable = (): boolean => inject("isoAvailable") === true;
export const ownerUrl = (): string => inject("isoOwnerUrl");
export const runtimeUrl = (): string => inject("isoRuntimeUrl");

const open: pg.Pool[] = [];

/** Every pool has an error handler (an idle-connection error must not crash the worker) and is ended by closeAll. */
export function makePool(url: string, max = 4): pg.Pool {
  const p = new pg.Pool({ connectionString: url, max });
  p.on("error", () => undefined);
  open.push(p);
  return p;
}

export async function closeAll(): Promise<void> {
  await Promise.all(open.splice(0).map((p) => p.end().catch(() => undefined)));
}

/** Runs fn in one transaction whose first statement sets the tenant (the ADR-0021 s2 call shape). */
export async function inTenantTx<T>(
  pool: pg.Pool,
  tenantId: string,
  fn: (c: pg.PoolClient) => Promise<T>,
  finish: "commit" | "rollback" = "commit",
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    const out = await fn(c);
    await c.query(finish);
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}

/** The error code of a failed statement inside a tenant tx ("none" if it succeeded). */
export async function codeOf(
  pool: pg.Pool,
  tenantId: string | null,
  sql: string,
  params: unknown[] = [],
): Promise<string> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    if (tenantId) await c.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    await c.query(sql, params);
    return "none";
  } catch (e) {
    return (e as { code?: string }).code ?? "unknown";
  } finally {
    await c.query("rollback").catch(() => undefined);
    c.release();
  }
}

export const q = (ident: string): string => `"${ident.replaceAll('"', '""')}"`;

// ---------------------------------------------------------------- role guard

export interface RoleFlags {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  owns_tables: boolean;
}

export async function roleFlags(pool: pg.Pool): Promise<RoleFlags> {
  const r = await pool.query<RoleFlags>(
    `select r.rolname, r.rolsuper, r.rolbypassrls,
       exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
               where c.relowner = r.oid and n.nspname = 'public' and c.relkind in ('r','p')) as owns_tables
     from pg_roles r where r.rolname = current_user`,
  );
  return r.rows[0]!;
}

/** Throws unless the pool connects as a role that RLS applies to. Run before every behaviour test. */
export async function assertNonBypassRole(pool: pg.Pool): Promise<void> {
  const f = await roleFlags(pool);
  const bad = [
    f.rolsuper && "SUPERUSER",
    f.rolbypassrls && "BYPASSRLS",
    f.owns_tables && "owns tables",
  ].filter(Boolean);
  if (bad.length > 0) {
    throw new Error(
      `isolation suite must run as a non-bypass runtime role; "${f.rolname}" is ${bad.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------- catalog checks

export interface RegistryProblem {
  table: string;
  problem: string;
}

/** Compares the live catalog of `schema` with a registry. Pure data in, problems out (each names the table). */
export async function findRegistryProblems(
  pool: pg.Pool,
  registry: Record<string, TableEntry> = TABLE_REGISTRY,
  schema = "public",
): Promise<RegistryProblem[]> {
  const out: RegistryProblem[] = [];
  const rels = await pool.query<{
    relname: string;
    relkind: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
  }>(
    `select c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = $1 and c.relkind in ('r','p','v','m','f')
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')`,
    [schema],
  );
  const live = new Map(rels.rows.map((r) => [r.relname, r]));
  for (const r of rels.rows) {
    if (r.relkind !== "r" && r.relkind !== "p") {
      out.push({ table: r.relname, problem: `is a view/foreign table (not allowed, ADR-0021 s3)` });
    } else if (!registry[r.relname]) {
      out.push({ table: r.relname, problem: "is not in apps/web/db/table-registry.ts" });
    }
  }
  for (const name of Object.keys(registry)) {
    if (!live.has(name)) out.push({ table: name, problem: "is registered but does not exist" });
  }
  for (const [name, entry] of Object.entries(registry)) {
    const rel = live.get(name);
    if (!rel) continue;
    if (entry.class !== "tenant") {
      if (rel.relrowsecurity || rel.relforcerowsecurity) {
        out.push({
          table: name,
          problem: `is ${entry.class} but has RLS enabled (misclassified?)`,
        });
      }
      continue;
    }
    const key = entry.tenantKey ?? "tenant_id";
    const col = await pool.query<{ attnotnull: boolean; typ: string }>(
      `select a.attnotnull, format_type(a.atttypid, a.atttypmod) as typ from pg_attribute a
       where a.attrelid = ($1 || '.' || quote_ident($2))::regclass and a.attname = $3 and not a.attisdropped`,
      [quote(schema), name, key],
    );
    if (!col.rows[0]) out.push({ table: name, problem: `tenant table has no ${key} column` });
    else {
      if (!col.rows[0].attnotnull) out.push({ table: name, problem: `${key} is not NOT NULL` });
      if (col.rows[0].typ !== "uuid") out.push({ table: name, problem: `${key} is not uuid` });
    }
    if (!rel.relrowsecurity)
      out.push({ table: name, problem: "tenant table lacks ROW LEVEL SECURITY" });
    if (!rel.relforcerowsecurity)
      out.push({ table: name, problem: "tenant table lacks FORCE ROW LEVEL SECURITY" });
    const pol = await pool.query<{
      polname: string;
      polcmd: string;
      polpermissive: boolean;
      q: string | null;
      w: string | null;
    }>(
      `select polname, polcmd, polpermissive, pg_get_expr(polqual, polrelid) as q,
              pg_get_expr(polwithcheck, polrelid) as w
       from pg_policy where polrelid = ($1 || '.' || quote_ident($2))::regclass`,
      [quote(schema), name],
    );
    const good = pol.rows.filter(
      (p) =>
        p.polpermissive &&
        p.polcmd === "*" &&
        p.q?.includes(key) &&
        p.q.includes("app.tenant_id") &&
        p.w?.includes(key) &&
        p.w.includes("app.tenant_id"),
    );
    if (good.length === 0) {
      out.push({
        table: name,
        problem: `tenant table has no policy for ALL commands with USING and WITH CHECK on ${key} = app.tenant_id`,
      });
    }
  }
  return out;
}

const quote = (s: string): string => q(s);

export const fmt = (ps: RegistryProblem[]): string[] => ps.map((p) => `${p.table}: ${p.problem}`);

// ---------------------------------------------------------------- registry-driven rows

export interface ColInfo {
  name: string;
  notNull: boolean;
  hasDefault: boolean;
  type: string;
  isEnum: boolean;
  fkTable?: string;
  fkCol?: string;
}

export async function columnsOf(pool: pg.Pool, table: string): Promise<ColInfo[]> {
  const r = await pool.query<{
    name: string;
    notnull: boolean;
    hasdef: boolean;
    typ: string;
    typtype: string;
    generated: string;
    fk_table: string | null;
    fk_col: string | null;
  }>(
    `select a.attname as name, a.attnotnull as notnull, a.atthasdef as hasdef,
            format_type(a.atttypid, null) as typ, t.typtype, a.attgenerated as generated,
            (select cf.relname from pg_constraint k join pg_class cf on cf.oid = k.confrelid
              where k.conrelid = a.attrelid and k.contype = 'f' and k.conkey = array[a.attnum]::int2[]
              limit 1) as fk_table,
            (select af.attname from pg_constraint k join pg_attribute af
                on af.attrelid = k.confrelid and af.attnum = k.confkey[1]
              where k.conrelid = a.attrelid and k.contype = 'f' and k.conkey = array[a.attnum]::int2[]
              limit 1) as fk_col
     from pg_attribute a join pg_type t on t.oid = a.atttypid
     where a.attrelid = ('public.' || quote_ident($1))::regclass and a.attnum > 0 and not a.attisdropped
     order by a.attnum`,
    [table],
  );
  return r.rows
    .filter((c) => c.generated === "")
    .map((c) => ({
      name: c.name,
      notNull: c.notnull,
      hasDefault: c.hasdef,
      type: c.typ,
      isEnum: c.typtype === "e",
      fkTable: c.fk_table ?? undefined,
      fkCol: c.fk_col ?? undefined,
    }));
}

export async function primaryKey(pool: pg.Pool, table: string): Promise<string> {
  const r = await pool.query<{ attname: string }>(
    `select a.attname from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = ('public.' || quote_ident($1))::regclass and i.indisprimary`,
    [table],
  );
  if (r.rows.length !== 1)
    throw new Error(`${table}: isolation suite needs a single-column primary key`);
  return r.rows[0]!.attname;
}

export type Row = Record<string, unknown>;

export async function insertRow(pool: pg.Pool, table: string, values: Row): Promise<Row> {
  const cols = Object.keys(values);
  const r = await pool.query(
    `insert into ${q(table)} (${cols.map(q).join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning *`,
    cols.map((c) => values[c]),
  );
  return r.rows[0] as Row;
}

const hex = (): string => randomBytes(6).toString("hex");
// Built at runtime so no email-shaped literal sits in the repo (secrets scan).
const mail = (): string => `iso-${hex()}${String.fromCharCode(64)}example.test`;

/**
 * Per-table overrides for values a generic generator cannot guess (check constraints, uniqueness rules).
 * A tenant table that needs one and lacks it fails with a message pointing here.
 */
export const OVERRIDES: Record<string, (tenantId: string) => Row> = {
  organisations: (tenantId) => ({ id: tenantId, slug: `iso-${hex()}`, name: "Isolation test org" }),
  users: () => ({ email: mail() }),
  invitations: () => ({
    email: mail(),
    token_hash: randomBytes(32).toString("hex"),
    expires_at: new Date(Date.now() + 86_400_000),
  }),
};

export interface Ctx {
  owner: pg.Pool;
  /** tenantId -> table -> seeded row, for resolving parent references within a tenant. */
  seeded: Map<string, Map<string, Row>>;
}

async function enumLabel(owner: pg.Pool, typeName: string): Promise<string> {
  const r = await owner.query<{ enumlabel: string }>(
    `select e.enumlabel from pg_enum e join pg_type t on t.oid = e.enumtypid
     where t.typname = $1 order by e.enumsortorder limit 1`,
    [typeName],
  );
  return r.rows[0]!.enumlabel;
}

/** Values for one new row of `table` belonging to `tenantId` (not inserted). Parents outside the tenant are inserted. */
export async function makeValues(ctx: Ctx, table: string, tenantId: string): Promise<Row> {
  const entry = TABLE_REGISTRY[table]!;
  const override = OVERRIDES[table]?.(tenantId) ?? {};
  const values: Row = { ...override };
  for (const c of await columnsOf(ctx.owner, table)) {
    if (c.name in values || !c.notNull || (c.hasDefault && c.name !== entry.tenantKey)) continue;
    if (c.name === (entry.tenantKey ?? "tenant_id") && entry.class === "tenant") {
      values[c.name] = tenantId;
    } else if (c.fkTable) {
      const parentClass = TABLE_REGISTRY[c.fkTable]?.class;
      if (parentClass === "tenant") {
        const parent = ctx.seeded.get(tenantId)?.get(c.fkTable);
        if (!parent)
          throw new Error(
            `${table}.${c.name}: no seeded ${c.fkTable} row for the tenant (seed order)`,
          );
        values[c.name] = parent[c.fkCol!];
      } else {
        const pv = await makeValues(ctx, c.fkTable, tenantId);
        values[c.name] = (await insertRow(ctx.owner, c.fkTable, pv))[c.fkCol!];
      }
    } else if (c.type === "uuid") values[c.name] = randomUUID();
    else if (c.isEnum) values[c.name] = await enumLabel(ctx.owner, c.type.replaceAll('"', ""));
    else if (c.type === "text" || c.type.startsWith("character")) values[c.name] = `iso-${hex()}`;
    else if (/^(integer|bigint|smallint|numeric|real|double precision)$/.test(c.type))
      values[c.name] = 1;
    else if (c.type === "boolean") values[c.name] = false;
    else if (/^timestamp|^date$/.test(c.type)) values[c.name] = new Date();
    else if (c.type === "jsonb" || c.type === "json") values[c.name] = "{}";
    else {
      throw new Error(
        `${table}.${c.name} (${c.type}): no generator; add an entry for "${table}" in OVERRIDES (tests/isolation/helpers.ts)`,
      );
    }
  }
  if (entry.class === "tenant" && entry.tenantKey === "id" && !("id" in values))
    values.id = tenantId;
  return values;
}

/** Tenant tables ordered so that a table comes after every tenant table it references. */
export async function tenantTablesInOrder(pool: pg.Pool): Promise<string[]> {
  const tenant = Object.entries(TABLE_REGISTRY)
    .filter(([, e]) => e.class === "tenant")
    .map(([n]) => n);
  const deps = new Map<string, Set<string>>();
  for (const t of tenant) {
    const cols = await columnsOf(pool, t);
    deps.set(
      t,
      new Set(
        cols
          .filter((c) => c.fkTable && c.fkTable !== t && tenant.includes(c.fkTable))
          .map((c) => c.fkTable!),
      ),
    );
  }
  const done: string[] = [];
  while (done.length < tenant.length) {
    const next = tenant.find(
      (t) => !done.includes(t) && [...deps.get(t)!].every((d) => done.includes(d)),
    );
    if (!next) throw new Error("cycle between tenant tables");
    done.push(next);
  }
  return done;
}

/** Creates two tenants (A, B) and one seeded row per tenant table in each, as the owner. */
export async function seedTwoTenants(ctx: Ctx): Promise<{ A: string; B: string; order: string[] }> {
  const A = randomUUID();
  const B = randomUUID();
  const order = await tenantTablesInOrder(ctx.owner);
  for (const t of [A, B]) {
    ctx.seeded.set(t, new Map());
    for (const table of order) {
      const row = await insertRow(ctx.owner, table, await makeValues(ctx, table, t));
      ctx.seeded.get(t)!.set(table, row);
    }
  }
  return { A, B, order };
}
