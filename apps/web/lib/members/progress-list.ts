// Admin members + progress listing (T-148). Reusable: the T-149 CSV export calls the same function.
// Runs inside the guard's tenant transaction after a members.read allow. At most 3 statements per call, whatever the
// member count: (1) assigned paths with their role topics, (2) prerequisite edges, (3) one aggregate member page.
import { sql, type SQL } from "drizzle-orm";
import { computeDelta } from "@laf/graph";
import { z } from "zod";
import { rowsOf } from "../db/identity-exec";
import type { TenantTx } from "../db";

export const PAGE_SIZE = 50;
export const MEMBER_SORTS = ["name", "last_active"] as const;
export type MemberSort = (typeof MEMBER_SORTS)[number];
export type SortDir = "asc" | "desc";

export interface AssignedPathInfo {
  fromRole: string;
  toRole: string;
  label: string;
  /** Topics a learner must still learn on this path (the roadmap delta). */
  total: number;
}

export const MemberProgressRowSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(["learner", "tenant_admin"]),
  status: z.enum(["invited", "active", "deactivated"]),
  lastActive: z.date().nullable(),
  /** Completed topics per assigned path, same order as `paths`. */
  done: z.array(z.number().int().nonnegative()),
});
export type MemberProgressRow = z.infer<typeof MemberProgressRowSchema>;

export interface MemberProgressPage {
  paths: AssignedPathInfo[];
  rows: MemberProgressRow[];
  total: number;
  page: number;
  pageCount: number;
}

export interface MemberProgressQuery {
  page?: number;
  sort?: MemberSort;
  dir?: SortDir;
  /** Rows per page. Defaults to PAGE_SIZE; the CSV export (T-149) asks for one page of cap + 1 rows. */
  pageSize?: number;
}

/** Parses untrusted search params into a safe query (unknown values fall back to defaults). */
export function parseMemberQuery(sp: {
  page?: string | string[];
  sort?: string | string[];
  dir?: string | string[];
}): Required<Omit<MemberProgressQuery, "pageSize">> {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const page = Number.parseInt(one(sp.page) ?? "1", 10);
  const sort = MEMBER_SORTS.find((s) => s === one(sp.sort)) ?? "name";
  const dir = one(sp.dir) === "desc" ? "desc" : "asc";
  return { page: Number.isFinite(page) && page > 0 && page < 100000 ? page : 1, sort, dir };
}

export async function listMemberProgress(
  tx: TenantTx,
  q: MemberProgressQuery = {},
): Promise<MemberProgressPage> {
  const page = Math.max(1, Math.floor(q.page ?? 1));
  const sort: MemberSort = q.sort ?? "name";
  const dir: SortDir = q.dir === "desc" ? "desc" : "asc";
  const pageSize = Math.max(1, Math.floor(q.pageSize ?? PAGE_SIZE));

  // tenant-raw: statements run on the guard's transaction; every one filters by tenant id explicitly (and RLS applies)
  const raw = tx.raw;
  // (1) Assigned paths and the role topics of both ends. tenant-raw: path_assignments is tenant class (explicit
  // tenant filter on top of RLS); roles and role_topics are shared catalog tables.
  const pathRows = rowsOf(
    await raw.execute(sql`
      SELECT pa.from_role AS "fromRole", pa.to_role AS "toRole", fr.name AS "fromName", tr.name AS "toName",
             rt.role_id AS "roleId", rt.topic_id AS "topicId", rt.kind AS kind
      FROM path_assignments pa
      JOIN roles fr ON fr.id = pa.from_role
      JOIN roles tr ON tr.id = pa.to_role
      LEFT JOIN role_topics rt ON rt.role_id IN (pa.from_role, pa.to_role)
      WHERE pa.tenant_id = ${tx.tenantId}::uuid
      ORDER BY pa.created_at, pa.id`),
  );
  type Acc = {
    fromRole: string;
    toRole: string;
    label: string;
    requires: string[];
    covers: string[];
  };
  const acc = new Map<string, Acc>();
  for (const r of pathRows) {
    const key = `${String(r.fromRole)}\u0000${String(r.toRole)}`;
    let a = acc.get(key);
    if (!a) {
      a = {
        fromRole: String(r.fromRole),
        toRole: String(r.toRole),
        label: `${String(r.fromName)} to ${String(r.toName)}`,
        requires: [],
        covers: [],
      };
      acc.set(key, a);
    }
    if (r.roleId === a.toRole && r.kind === "requires") a.requires.push(String(r.topicId));
    if (r.roleId === a.fromRole && r.kind === "covers") a.covers.push(String(r.topicId));
  }

  // (2) Edges (shared catalog), only when something is assigned.
  const edges = acc.size
    ? rowsOf(
        await raw.execute(
          sql`SELECT topic_id AS "topicId", prerequisite_id AS "prerequisiteId" FROM topic_edges`,
        ),
      ).map((e) => ({ topicId: String(e.topicId), prerequisiteId: String(e.prerequisiteId) }))
    : [];
  const paths: AssignedPathInfo[] = [];
  const topicSets: string[][] = [];
  for (const a of acc.values()) {
    const order = computeDelta({ requires: a.requires, covers: a.covers, edges }).order;
    paths.push({ fromRole: a.fromRole, toRole: a.toRole, label: a.label, total: order.length });
    topicSets.push(order);
  }

  // (3) One aggregate page: members + email + last active + completed counts per path (correlated counts, no N+1).
  const doneCols: SQL[] = topicSets.map((ids, i) =>
    ids.length === 0
      ? sql`0 AS ${sql.identifier(`d${i}`)}`
      : sql`(SELECT count(*)::int FROM progress p WHERE p.membership_id = m.id AND p.tenant_id = m.tenant_id
          AND p.state = 'done' AND p.topic_id = ANY(ARRAY[${sql.join(
            ids.map((t) => sql`${t}`),
            sql`, `,
          )}]::text[])) AS ${sql.identifier(`d${i}`)}`,
  );
  const select = sql.join(
    [
      sql`m.id, u.email, m.role, m.status`,
      sql`GREATEST(
        (SELECT max(p.updated_at) FROM progress p WHERE p.membership_id = m.id AND p.tenant_id = m.tenant_id),
        (SELECT max(s.created_at) FROM sessions s WHERE s.membership_id = m.id AND s.tenant_id = m.tenant_id)
      ) AS "lastActive"`,
      sql`count(*) OVER ()::int AS "total"`,
      ...doneCols,
    ],
    sql`, `,
  );
  const d = dir === "desc" ? sql`DESC` : sql`ASC`;
  const order =
    sort === "last_active"
      ? sql`"lastActive" ${d} NULLS LAST, u.email ASC, m.id ASC`
      : sql`u.email ${d}, m.id ASC`;
  const memberRows = rowsOf(
    await raw.execute(sql`
      SELECT ${select}
      FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.tenant_id = ${tx.tenantId}::uuid
      ORDER BY ${order}
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
  );
  const total = memberRows.length ? Number(memberRows[0]!.total) : 0;
  const rows = memberRows.map((r) =>
    MemberProgressRowSchema.parse({
      id: r.id,
      email: r.email,
      role: r.role,
      status: r.status,
      lastActive: r.lastActive ? new Date(r.lastActive as string | Date) : null,
      done: topicSets.map((_, i) => Number(r[`d${i}`])),
    }),
  );
  return { paths, rows, total, page, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}
