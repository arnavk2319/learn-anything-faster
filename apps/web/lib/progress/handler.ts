// Shared pipeline and the three handlers for tenant progress (T-146 design 4). Dependency-injected so unit and
// integration tests run without Next, Sentry or the real session provider.
import { and, eq, isNull, sql } from "drizzle-orm";
import { memberships, progress } from "../../db/schema";
import type { AuthzCtx, Resolver } from "../authz/guard";
import type { TenantTx } from "../db";
import { filterKnownTopics } from "./import-payload";
import {
  ImportBodySchema,
  ProgressRowSchema,
  SetProgressBodySchema,
  TopicIdParamSchema,
  type ProgressRowT,
} from "./schemas";

export const MAX_BODY_BYTES = 64 * 1024;
export const PUT_LIMIT_PER_HOUR = 120;
export const IMPORT_LIMIT_PER_HOUR = 5;

export interface ProgressDeps {
  now: () => Date;
  /** Subset of `ids` that exist in the catalog (global topics table). Runs on the guard's transaction. */
  knownTopics: (ids: string[], tx: TenantTx) => Promise<string[]>;
  /** false = over the limit. Fail-open is the implementation's job. Runs on the guard's transaction. */
  limit: (kind: "put" | "import", membershipId: string, tx: TenantTx) => Promise<boolean>;
  /** Outcome class only. Never ids, bodies or cookies. */
  report: (tag: string, errorClass?: string) => void;
}

/** The caller's own membership is the resource: progress is never addressed by a client-supplied id. */
export const ownProgress: Resolver<unknown> = async ({ tenantId, session }) => ({
  tenantId,
  ownerMembershipId: session.membershipId,
});

const empty = (status: number) => new Response(null, { status });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

async function readJsonBody(
  req: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return { ok: false, res: empty(415) };
  try {
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES)
      return { ok: false, res: json(400, { error: "invalid_request" }) };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: json(400, { error: "invalid_request" }) };
  }
}

const toRow = (r: { topicId: string; state: "opened" | "done"; updatedAt: Date }): ProgressRowT =>
  ProgressRowSchema.parse({
    topicId: r.topicId,
    state: r.state,
    updatedAt: r.updatedAt.toISOString(),
  });

type Ctx<P> = AuthzCtx<P>;

export async function progressGet(c: Ctx<unknown>): Promise<Response> {
  const membershipId = c.session.membershipId;
  const rows = await c.tx.from(progress).where(eq(progress.membershipId, membershipId));
  const m = await c.tx.from(memberships).where(eq(memberships.id, membershipId));
  const topics = rows.map(toRow).sort((x, y) => (x.topicId < y.topicId ? -1 : 1));
  return json(200, { topics, importAvailable: (m[0]?.progressImportedAt ?? null) === null });
}

export async function progressPut(c: Ctx<unknown>, deps: ProgressDeps): Promise<Response> {
  const { tx } = c;
  const membershipId = c.session.membershipId;
  const b = await readJsonBody(c.req);
  if (!b.ok) return b.res;
  const topic = TopicIdParamSchema.safeParse((c.params as { topicId?: unknown } | null)?.topicId);
  const body = SetProgressBodySchema.safeParse(b.body);
  if (!topic.success || !body.success) return json(400, { error: "invalid_request" });
  if (!(await deps.limit("put", membershipId, tx))) return empty(429);
  const known = await deps.knownTopics([topic.data], tx);
  if (!known.includes(topic.data)) return json(404, { error: "unknown_topic" });
  const now = deps.now();
  await tx.upsert(
    progress,
    { tenantId: c.tenantId, membershipId, topicId: topic.data, state: body.data.state },
    {
      target: [progress.membershipId, progress.topicId],
      set: { state: body.data.state, updatedAt: now },
      setWhere: sql`${progress.state} is distinct from excluded.state`,
    },
  );
  const cur = await tx
    .from(progress)
    .where(and(eq(progress.membershipId, membershipId), eq(progress.topicId, topic.data))!);
  deps.report("progress_set");
  return json(
    200,
    toRow(cur[0] ?? { topicId: topic.data, state: body.data.state, updatedAt: now }),
  );
}

export async function progressImport(c: Ctx<unknown>, deps: ProgressDeps): Promise<Response> {
  const { tx } = c;
  const membershipId = c.session.membershipId;
  const b = await readJsonBody(c.req);
  if (!b.ok) return b.res;
  const body = ImportBodySchema.safeParse(b.body);
  if (!body.success) return json(400, { error: "invalid_request" });
  if (!(await deps.limit("import", membershipId, tx))) return empty(429);
  const entries = Object.entries(body.data.topics);
  const ids = entries.map(([id]) => id);
  const known = new Set(filterKnownTopics(ids, new Set(await deps.knownTopics(ids, tx))));
  const now = deps.now();
  // The marker and the inserts share the guard's transaction: a failure rolls the marker back so the learner can retry.
  const won = await tx
    .update(memberships)
    .set({ progressImportedAt: now })
    .where(and(eq(memberships.id, membershipId), isNull(memberships.progressImportedAt))!);
  if (won.length === 0) return json(200, { imported: 0, alreadyImported: true });
  const inserted = await tx.insertIgnore(
    progress,
    entries
      .filter(([id]) => known.has(id))
      .map(([topicId, state]) => ({
        tenantId: c.tenantId,
        membershipId,
        topicId,
        state,
        updatedAt: now,
      })),
  );
  deps.report("progress_imported");
  return json(200, { imported: inserted.length, alreadyImported: false });
}
