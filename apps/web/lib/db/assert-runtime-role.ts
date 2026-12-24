import { TenantRoleError } from "./errors";

export interface RoleRow {
  rolsuper: boolean;
  rolbypassrls: boolean;
  owns_tables: boolean;
}

export const ROLE_CHECK_SQL = `select r.rolsuper, r.rolbypassrls,
  exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relowner = r.oid and n.nspname = 'public' and c.relkind in ('r','p')) as owns_tables
from pg_roles r where r.rolname = current_user`;

/** Pure core: throws TenantRoleError naming which flag failed. */
export function evaluateRoleRow(row: RoleRow | undefined): void {
  if (!row) throw new TenantRoleError("runtime role not found in pg_roles");
  const bad: string[] = [];
  if (row.rolsuper) bad.push("rolsuper");
  if (row.rolbypassrls) bad.push("rolbypassrls");
  if (row.owns_tables) bad.push("owns tenant tables");
  if (bad.length > 0) {
    throw new TenantRoleError(`runtime DB role is unsafe: ${bad.join(", ")}`);
  }
}

export interface QueryClient {
  query(sql: string): Promise<{ rows: RoleRow[] }>;
}

export async function assertRuntimeRole(client: QueryClient): Promise<void> {
  const res = await client.query(ROLE_CHECK_SQL);
  evaluateRoleRow(res.rows[0]);
}

/** Startup hook (instrumentation.ts). Skips in tests, non-node runtimes, builds, and DB-less local dev. */
export async function assertRuntimeRoleOnStartup(
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (env.NODE_ENV === "test") return;
  if (env.NEXT_RUNTIME !== "nodejs") return;
  if (env.NEXT_PHASE === "phase-production-build") return;
  const prod = env.NODE_ENV === "production";
  if (!prod && !env.DATABASE_URL_RUNTIME) return;
  const { getRuntimeHandle } = await import("./pool");
  await assertRuntimeRole(await getRuntimeHandle());
}
