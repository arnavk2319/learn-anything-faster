// Learner home data (T-154). Runs inside the guard's tenant transaction after a paths.read_assigned allow.
// Exactly 3 statements whatever the number of assigned paths: (1) assignments with role facts and role topics,
// (2) prerequisite edges, (3) the caller's own done rows. Never reads another member's rows or any email.
import { sql } from "drizzle-orm";
import { computeDelta } from "@laf/graph";
import { rowsOf } from "../db/identity-exec";
import type { TenantTx } from "../db";
import { isCuratedPair } from "../roadmap/service";

export interface LearnerPath {
  id: string;
  fromName: string;
  toName: string;
  assignedAt: Date;
  /** Topics on the path (the roadmap delta) and how many of them this member marked done. */
  total: number;
  done: number;
  /** Public Learn/roadmap page for the pair. */
  roadmapHref: string;
  /** Catalog role ids, used to link to the in-tenant path page. */
  fromRole: string;
  toRole: string;
}

export async function loadLearnerPaths(tx: TenantTx, membershipId: string): Promise<LearnerPath[]> {
  const raw = tx.raw; // tenant-raw: guard's own transaction; every tenant-class statement filters tenant_id explicitly
  // path_assignments is tenant class (explicit tenant filter on top of RLS); roles and role_topics are shared catalog.
  const rows = rowsOf(
    await raw.execute(sql`
      SELECT pa.id AS id, pa.created_at AS "createdAt", pa.from_role AS "fromRole", pa.to_role AS "toRole",
             fr.name AS "fromName", fr.status AS "fromStatus", tr.name AS "toName", tr.status AS "toStatus",
             rt.role_id AS "roleId", rt.topic_id AS "topicId", rt.kind AS kind
      FROM path_assignments pa
      JOIN roles fr ON fr.id = pa.from_role
      JOIN roles tr ON tr.id = pa.to_role
      LEFT JOIN role_topics rt ON rt.role_id IN (pa.from_role, pa.to_role)
      WHERE pa.tenant_id = ${tx.tenantId}::uuid
      ORDER BY pa.created_at, pa.id`),
  );
  type Acc = {
    id: string;
    fromRole: string;
    toRole: string;
    fromName: string;
    toName: string;
    fromStatus: string;
    toStatus: string;
    createdAt: Date;
    requires: string[];
    covers: string[];
  };
  const acc = new Map<string, Acc>();
  for (const r of rows) {
    const id = String(r.id);
    let a = acc.get(id);
    if (!a) {
      a = {
        id,
        fromRole: String(r.fromRole),
        toRole: String(r.toRole),
        fromName: String(r.fromName),
        toName: String(r.toName),
        fromStatus: String(r.fromStatus),
        toStatus: String(r.toStatus),
        createdAt: new Date(r.createdAt as string | Date),
        requires: [],
        covers: [],
      };
      acc.set(id, a);
    }
    if (r.roleId === a.toRole && r.kind === "requires") a.requires.push(String(r.topicId));
    if (r.roleId === a.fromRole && r.kind === "covers") a.covers.push(String(r.topicId));
  }
  // Paths whose pair is no longer curated are hidden from learners (kept for admins elsewhere).
  const live = [...acc.values()].filter((a) =>
    isCuratedPair(
      { id: a.fromRole, status: a.fromStatus },
      { id: a.toRole, status: a.toStatus },
      a.requires.length,
    ),
  );
  if (live.length === 0) return [];

  // topic_edges is a shared catalog table.
  const edges = rowsOf(
    await raw.execute(
      sql`SELECT topic_id AS "topicId", prerequisite_id AS "prerequisiteId" FROM topic_edges`,
    ),
  ).map((e) => ({ topicId: String(e.topicId), prerequisiteId: String(e.prerequisiteId) }));

  // progress is tenant class; filtered to the caller's own membership and tenant.
  const doneRows = rowsOf(
    await raw.execute(sql`
      SELECT topic_id AS "topicId" FROM progress
      WHERE tenant_id = ${tx.tenantId}::uuid AND membership_id = ${membershipId}::uuid AND state = 'done'`),
  );
  const done = new Set(doneRows.map((d) => String(d.topicId)));

  return live.map((a) => {
    const order = computeDelta({ requires: a.requires, covers: a.covers, edges }).order;
    return {
      id: a.id,
      fromName: a.fromName,
      toName: a.toName,
      assignedAt: a.createdAt,
      total: order.length,
      done: order.filter((t) => done.has(t)).length,
      fromRole: a.fromRole,
      toRole: a.toRole,
      roadmapHref: `/roadmap/${encodeURIComponent(a.fromRole)}/${encodeURIComponent(a.toRole)}`,
    };
  });
}
