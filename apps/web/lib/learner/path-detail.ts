// Assigned path detail data (T-155). Runs inside the guard's tenant transaction after a paths.read_assigned allow.
// Only a pair currently assigned to this tenant and still curated resolves; anything else is null (the page 404s),
// so the route cannot be used to browse the catalog or probe another tenant's assignments.
// Reads only the caller's own progress rows; never selects a member name or email.
import { sql } from "drizzle-orm";
import { computeDelta } from "@laf/graph";
import { rowsOf } from "../db/identity-exec";
import type { TenantTx } from "../db";
import type { Resolver } from "../authz/guard";
import { isCuratedPair } from "../roadmap/service";

export type TopicStatus = "none" | "opened" | "done";

export interface PathTopic {
  id: string;
  name: string;
  area: string;
  status: TopicStatus;
}

export interface PathDetail {
  fromName: string;
  toName: string;
  topics: PathTopic[];
  done: number;
  /** Public roadmap page for the pair (anonymous B2C page, opened as is). */
  roadmapHref: string;
}

const ID_RE = /^[a-z0-9][a-z0-9._-]{0,199}$/i;

type Facts = { fromName: string; toName: string; requires: string[]; covers: string[] };

async function loadFacts(tx: TenantTx, from: string, to: string): Promise<Facts | null> {
  if (!ID_RE.test(from) || !ID_RE.test(to)) return null;
  // tenant-raw: guard's own transaction; path_assignments is tenant class (explicit tenant filter on top of RLS)
  const raw = tx.raw;
  const rows = rowsOf(
    await raw.execute(sql`
      SELECT fr.name AS "fromName", fr.status AS "fromStatus", tr.name AS "toName", tr.status AS "toStatus",
             rt.role_id AS "roleId", rt.topic_id AS "topicId", rt.kind AS kind
      FROM path_assignments pa
      JOIN roles fr ON fr.id = pa.from_role
      JOIN roles tr ON tr.id = pa.to_role
      LEFT JOIN role_topics rt ON rt.role_id IN (pa.from_role, pa.to_role)
      WHERE pa.tenant_id = ${tx.tenantId}::uuid AND pa.from_role = ${from} AND pa.to_role = ${to}`),
  );
  const first = rows.at(0);
  if (!first) return null;
  const requires = rows
    .filter((r) => r.roleId === to && r.kind === "requires")
    .map((r) => String(r.topicId));
  const covers = rows
    .filter((r) => r.roleId === from && r.kind === "covers")
    .map((r) => String(r.topicId));
  const live = isCuratedPair(
    { id: from, status: String(first.fromStatus) },
    { id: to, status: String(first.toStatus) },
    requires.length,
  );
  return live
    ? { fromName: String(first.fromName), toName: String(first.toName), requires, covers }
    : null;
}

/** Resolver for paths.read_assigned on one pair: null (404) unless assigned to this tenant and curated. */
export const assignedPairResource: Resolver<{ slug: string; from: string; to: string }> = async ({
  tx,
  tenantId,
  params,
}) => ((await loadFacts(tx, params.from, params.to)) ? { tenantId } : null);

export async function loadPathDetail(
  tx: TenantTx,
  membershipId: string,
  from: string,
  to: string,
): Promise<PathDetail | null> {
  const facts = await loadFacts(tx, from, to);
  if (!facts) return null;
  const raw = tx.raw; // tenant-raw: guard's own transaction; progress statement filters tenant_id and membership_id
  const edges = rowsOf(
    await raw.execute(
      sql`SELECT topic_id AS "topicId", prerequisite_id AS "prerequisiteId" FROM topic_edges`,
    ),
  ).map((e) => ({ topicId: String(e.topicId), prerequisiteId: String(e.prerequisiteId) }));
  const order = computeDelta({ requires: facts.requires, covers: facts.covers, edges }).order;

  const names = new Map<string, { name: string; area: string }>();
  const states = new Map<string, TopicStatus>();
  if (order.length > 0) {
    const ids = sql.join(
      order.map((i) => sql`${i}`),
      sql`, `,
    );
    for (const t of rowsOf(
      await raw.execute(sql`SELECT id, name, area FROM topics WHERE id IN (${ids})`),
    ))
      names.set(String(t.id), { name: String(t.name), area: String(t.area) });
    // progress is tenant class; filtered to the caller's own membership and tenant.
    for (const p of rowsOf(
      await raw.execute(sql`
        SELECT topic_id AS "topicId", state FROM progress
        WHERE tenant_id = ${tx.tenantId}::uuid AND membership_id = ${membershipId}::uuid
          AND topic_id IN (${ids})`),
    ))
      states.set(String(p.topicId), p.state === "done" ? "done" : "opened");
  }
  const topics = order.flatMap((id): PathTopic[] => {
    const n = names.get(id);
    return n ? [{ id, name: n.name, area: n.area, status: states.get(id) ?? "none" }] : [];
  });
  return {
    fromName: facts.fromName,
    toName: facts.toName,
    topics,
    done: topics.filter((t) => t.status === "done").length,
    roadmapHref: `/roadmap/${encodeURIComponent(from)}/${encodeURIComponent(to)}`,
  };
}
