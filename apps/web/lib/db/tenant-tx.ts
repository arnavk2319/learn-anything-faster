// TenantTx: the narrow, tenant-scoped query surface handed to withTenant callbacks (T-130 design s1).
// Every builder carries the explicit tenant filter (layer 1); RLS under laf_runtime is layer 2.
import { and, eq, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  invitations,
  memberships,
  organisations,
  pathAssignments,
  progress,
} from "../../db/schema";
import { TABLE_REGISTRY } from "../../db/table-registry";
import { TenantConfigError, TenantMismatchError } from "./errors";
import type { RuntimeDb } from "./pool";

/** The drizzle transaction. Review-flagged: every use needs a `// tenant-raw: <reason>` comment. */
// tenant-raw: type definition
export type TenantRawTx = Parameters<Parameters<RuntimeDb["transaction"]>[0]>[0];

export type TenantTable =
  | typeof organisations
  | typeof memberships
  | typeof progress
  | typeof invitations
  | typeof pathAssignments;

interface TenantTableInfo {
  /** Row/insert property that holds the tenant key. */
  prop: "id" | "tenantId";
  column: PgColumn;
}

/** Keyed by registry name. A unit test asserts this equals the registry's `tenant` class tables. */
export const TENANT_TABLE_INFO: Record<string, TenantTableInfo> = {
  organisations: { prop: "id", column: organisations.id },
  memberships: { prop: "tenantId", column: memberships.tenantId },
  progress: { prop: "tenantId", column: progress.tenantId },
  invitations: { prop: "tenantId", column: invitations.tenantId },
  path_assignments: { prop: "tenantId", column: pathAssignments.tenantId },
};

function nameOf(t: TenantTable): string {
  const entry = Object.entries({
    organisations,
    memberships,
    progress,
    invitations,
    path_assignments: pathAssignments,
  }).find(([, v]) => v === t);
  if (!entry || TABLE_REGISTRY[entry[0]]?.class !== "tenant") {
    throw new TenantConfigError("table is not a tenant table");
  }
  return entry[0];
}

type Rows<T extends TenantTable> = T["$inferSelect"][];
/** Awaitable as-is (tenant filter only) or narrowed with `.where(extra)`, which is AND-ed, never replacing it. */
export type Scoped<R> = PromiseLike<R> & { where(extra: SQL): PromiseLike<R> };

export interface TenantTx {
  readonly tenantId: string;
  from<T extends TenantTable>(table: T): Scoped<Rows<T>>;
  insert<T extends TenantTable>(
    table: T,
  ): { values(v: T["$inferInsert"] | T["$inferInsert"][]): PromiseLike<Rows<T>> };
  /** INSERT ... ON CONFLICT (target) DO UPDATE SET set [WHERE setWhere] RETURNING. Tenant key is stamped. */
  upsert<T extends TenantTable>(
    table: T,
    row: T["$inferInsert"],
    opts: { target: PgColumn[]; set: Partial<T["$inferInsert"]>; setWhere?: SQL },
  ): PromiseLike<Rows<T>>;
  /** INSERT ... ON CONFLICT DO NOTHING RETURNING (rows actually inserted). Tenant key is stamped. */
  insertIgnore<T extends TenantTable>(table: T, rows: T["$inferInsert"][]): PromiseLike<Rows<T>>;
  update<T extends TenantTable>(table: T): { set(v: Partial<T["$inferInsert"]>): Scoped<Rows<T>> };
  delete<T extends TenantTable>(table: T): Scoped<Rows<T>>;
  // tenant-raw: type definition
  readonly raw: TenantRawTx;
}

/** Runs (or, in http mode, records) one statement. Builders are lazy, so passing them unawaited is safe. */
export type Exec = (q: PromiseLike<unknown>) => PromiseLike<unknown[]>;

function scoped<R>(run: (extra?: SQL) => PromiseLike<R>): Scoped<R> {
  return {
    then: (ok, err) => run().then(ok, err),
    where: (extra) => run(extra),
  };
}

export function makeTenantTx(
  tx: TenantRawTx,
  tenantId: string,
  exec: Exec,
  rawAllowed = true,
): TenantTx {
  const need = (): TenantRawTx => tx;
  const filter = (t: TenantTable, extra?: SQL): SQL => {
    const base = eq(TENANT_TABLE_INFO[nameOf(t)]!.column, tenantId);
    return extra ? and(base, extra)! : base;
  };
  const check = (t: TenantTable, row: Record<string, unknown>): Record<string, unknown> => {
    const prop = TENANT_TABLE_INFO[nameOf(t)]!.prop;
    if (row[prop] !== undefined && row[prop] !== tenantId) throw new TenantMismatchError();
    return { ...row, [prop]: tenantId };
  };
  const rows = <R>(q: PromiseLike<unknown>) => exec(q) as PromiseLike<R>;

  return {
    tenantId,
    from: (t) =>
      scoped((extra) =>
        rows(
          need()
            .select()
            .from(t as TenantTable)
            .where(filter(t, extra)),
        ),
      ),
    insert: (t) => ({
      values: (v) => {
        const list = (Array.isArray(v) ? v : [v]) as Record<string, unknown>[];
        const vals = list.map((r) => check(t, r));
        return rows(
          need()
            .insert(t)
            .values(vals as never)
            .returning(),
        );
      },
    }),
    upsert: (t, row, opts) => {
      const vals = check(t, row as Record<string, unknown>);
      return rows(
        need()
          .insert(t)
          .values(vals as never)
          .onConflictDoUpdate({
            target: opts.target,
            set: opts.set as never,
            ...(opts.setWhere ? { setWhere: opts.setWhere } : {}),
          })
          .returning(),
      );
    },
    insertIgnore: (t, list) => {
      if (list.length === 0) return Promise.resolve([] as never);
      const vals = list.map((r) => check(t, r as Record<string, unknown>));
      return rows(
        need()
          .insert(t)
          .values(vals as never)
          .onConflictDoNothing()
          .returning(),
      );
    },
    update: (t) => ({
      set: (v) => {
        const safe = v as Record<string, unknown>;
        const prop = TENANT_TABLE_INFO[nameOf(t)]!.prop;
        if (safe[prop] !== undefined && safe[prop] !== tenantId) throw new TenantMismatchError();
        return scoped((extra) =>
          rows(
            need()
              .update(t)
              .set(safe as never)
              .where(filter(t, extra))
              .returning(),
          ),
        );
      },
    }),
    delete: (t) => scoped((extra) => rows(need().delete(t).where(filter(t, extra)).returning())),
    get raw() {
      // tenant-raw: accessor definition
      if (!rawAllowed) throw new TenantConfigError("raw unavailable in http mode");
      return tx;
    },
  };
}
