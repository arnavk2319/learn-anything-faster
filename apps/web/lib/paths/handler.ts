// Company path assignment handlers (T-147 design 5). They run inside the T-135 guard (`withAuthz`), so the flag,
// session, origin, role and tenant checks already passed. Dependency-injected so tests need no Next or Sentry.
// Identity comes only from the session: tenantId and membershipId are never read from the body or query.
import { and, eq } from "drizzle-orm";
import { pathAssignments } from "../../db/schema";
import type { AuthzCtx } from "../authz/guard";
import type { TenantTx } from "../db";
import {
  AssignedPathSchema,
  AssignPathBodySchema,
  AssignmentIdSchema,
  checkAssignable,
  type AssignedPathT,
} from "./schemas";

export const MAX_BODY_BYTES = 4096;
export const MAX_ASSIGNMENTS_PER_TENANT = 50;
export const CHANGES_PER_ADMIN_PER_HOUR = 60;

export interface RoleFact {
  id: string;
  name: string;
  status: string;
  /** Number of `requires` topics of this role (the target needs at least one to be curated). */
  requiresCount: number;
}

export interface PathDeps {
  /** Facts for the given role ids from the shared catalog tables, read on the guard's transaction. */
  roles: (ids: string[], tx: TenantTx) => Promise<Map<string, RoleFact>>;
  /** false = over the limit or the store failed (fail closed). Runs on the guard's transaction. */
  limit: (membershipId: string, tx: TenantTx) => Promise<boolean>;
  /** Outcome class only. Never ids, role names or bodies. */
  report: (tag: string) => void;
}

const NO_STORE = { "cache-control": "no-store" };
const json = (status: number, body: unknown) => Response.json(body, { status, headers: NO_STORE });
const empty = (status: number) => new Response(null, { status, headers: NO_STORE });

async function readBody(
  req: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return { ok: false, res: empty(415) };
  try {
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES)
      return { ok: false, res: json(400, { error: "invalid_body" }) };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: json(400, { error: "invalid_body" }) };
  }
}

type Row = typeof pathAssignments.$inferSelect;

function toPath(r: Row, facts: Map<string, RoleFact>): AssignedPathT {
  const from = facts.get(r.fromRole);
  const to = facts.get(r.toRole);
  return AssignedPathSchema.parse({
    id: r.id,
    from: { id: r.fromRole, name: from?.name ?? r.fromRole },
    to: { id: r.toRole, name: to?.name ?? r.toRole },
    assignedAt: r.createdAt.toISOString(),
    available: checkAssignable(from, to, to?.requiresCount ?? 0),
  });
}

export async function listAssigned(c: AuthzCtx<unknown>, deps: PathDeps): Promise<Response> {
  const rows = await c.tx.from(pathAssignments);
  rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const ids = [...new Set(rows.flatMap((r) => [r.fromRole, r.toRole]))];
  const facts = ids.length ? await deps.roles(ids, c.tx) : new Map<string, RoleFact>();
  return json(200, { paths: rows.map((r) => toPath(r, facts)) });
}

export async function assignPath(c: AuthzCtx<unknown>, deps: PathDeps): Promise<Response> {
  const { tx } = c;
  const b = await readBody(c.req);
  if (!b.ok) return b.res;
  const body = AssignPathBodySchema.safeParse(b.body);
  if (!body.success) return json(400, { error: "invalid_body" });
  const { from, to } = body.data;
  if (!(await deps.limit(c.session.membershipId, tx))) {
    deps.report("path_limited");
    return json(429, { error: "rate_limited" });
  }
  const facts = await deps.roles([from, to], tx);
  // One code for unknown, not live and no topics: no enumeration of the catalog.
  if (!checkAssignable(facts.get(from), facts.get(to), facts.get(to)?.requiresCount ?? 0))
    return json(422, { error: "not_curated" });
  const existing = await tx.from(pathAssignments);
  if (existing.length >= MAX_ASSIGNMENTS_PER_TENANT) {
    deps.report("path_limit_reached");
    return json(409, { error: "limit_reached" });
  }
  // ON CONFLICT DO NOTHING: no read-then-insert race and no aborted transaction on a duplicate.
  const inserted = await tx.insertIgnore(pathAssignments, [
    {
      tenantId: c.tenantId,
      fromRole: from,
      toRole: to,
      assignedByMembershipId: c.session.membershipId,
    },
  ]);
  const row = inserted[0];
  if (!row) return json(409, { error: "already_assigned" });
  deps.report("path_assigned");
  return json(201, toPath(row, facts));
}

export async function unassignPath(
  c: AuthzCtx<{ id?: unknown }>,
  deps: PathDeps,
): Promise<Response> {
  const id = AssignmentIdSchema.safeParse(c.params?.id);
  if (!id.success) return json(400, { error: "invalid_body" });
  if (!(await deps.limit(c.session.membershipId, c.tx))) {
    deps.report("path_limited");
    return json(429, { error: "rate_limited" });
  }
  // Another tenant's id matches nothing (explicit filter plus RLS): same 404 as an unknown id.
  const gone = await c.tx.delete(pathAssignments).where(and(eq(pathAssignments.id, id.data))!);
  if (gone.length === 0) return empty(404);
  deps.report("path_unassigned");
  return empty(204);
}
