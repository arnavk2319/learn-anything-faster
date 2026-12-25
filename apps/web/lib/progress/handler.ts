// Shared pipeline and the three handlers for tenant progress (T-146 design 4). Dependency-injected so unit and
// integration tests run without Next, Sentry or the real session provider.
import { and, eq, isNull, sql } from "drizzle-orm";
import { memberships, progress } from "../../db/schema";
import { withTenant } from "../db";
import { sameAppOrigin } from "../identity/login-link";
import { parseSlugFromPath, resolveTenant, type SlugLookup } from "../tenant/resolve";
import type { AuthedSession, SessionProvider } from "../tenant/session-port";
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
  enabled: () => boolean;
  now: () => Date;
  appOrigin: string | undefined;
  sessions: () => Promise<SessionProvider> | SessionProvider;
  lookup?: SlugLookup;
  /** Subset of `ids` that exist in the catalog (global topics table). */
  knownTopics: (ids: string[]) => Promise<string[]>;
  /** false = over the limit. Fail-open is the implementation's job. */
  limit: (kind: "put" | "import", membershipId: string) => Promise<boolean>;
  /** Outcome class only. Never ids, bodies or cookies. */
  report: (tag: string, errorClass?: string) => void;
}

const HEADERS = { "cache-control": "no-store" };
const empty = (status: number) => new Response(null, { status, headers: HEADERS });
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...HEADERS, "content-type": "application/json" },
  });

interface Authed {
  tenantId: AuthedSession["sessionTenantId"];
  membershipId: string;
}

/** Flag, tenant, session. A Response means stop. Identity comes ONLY from the session. */
async function authenticate(req: Request, deps: ProgressDeps): Promise<Authed | Response> {
  if (!deps.enabled()) return empty(404);
  const slug = parseSlugFromPath(new URL(req.url).pathname);
  if (!slug) return empty(404);
  const r = await resolveTenant(slug, deps.lookup);
  if (!r.ok) return empty(404);
  const provider = await deps.sessions();
  const session = (await provider.get(req)) as AuthedSession | null;
  if (!session || !session.membershipId) return empty(401);
  // TODO(T-135): swap this local guard for withAuthz once the authz wrappers land.
  if (session.sessionTenantId !== r.tenantId) return empty(403);
  return { tenantId: r.tenantId, membershipId: session.membershipId };
}

type Body = { ok: true; body: unknown } | { ok: false; res: Response };

async function readJsonBody(req: Request, deps: ProgressDeps): Promise<Body> {
  if (!sameAppOrigin(req, deps.appOrigin)) return { ok: false, res: empty(403) };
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

const errClass = (e: unknown) => (e instanceof Error ? e.name : "UnknownError");

/** Pre-body checks for writes run before auth so flag-off stays a bare 404 and cheap rejects stay cheap. */
async function writeGuard(
  req: Request,
  deps: ProgressDeps,
): Promise<{ a: Authed; body: unknown } | Response> {
  if (!deps.enabled()) return empty(404);
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  const b = await readJsonBody(req, deps);
  if (!b.ok) return b.res;
  return { a, body: b.body };
}

const toRow = (r: { topicId: string; state: "opened" | "done"; updatedAt: Date }): ProgressRowT =>
  ProgressRowSchema.parse({
    topicId: r.topicId,
    state: r.state,
    updatedAt: r.updatedAt.toISOString(),
  });

export async function handleGet(req: Request, deps: ProgressDeps): Promise<Response> {
  const a = await authenticate(req, deps);
  if (a instanceof Response) return a;
  try {
    const { rows, importedAt } = await withTenant(a.tenantId, async (tx) => {
      const rows = await tx.from(progress).where(eq(progress.membershipId, a.membershipId));
      const m = await tx.from(memberships).where(eq(memberships.id, a.membershipId));
      return { rows, importedAt: m[0]?.progressImportedAt ?? null };
    });
    const topics = rows.map(toRow).sort((x, y) => (x.topicId < y.topicId ? -1 : 1));
    return json(200, { topics, importAvailable: importedAt === null });
  } catch (e) {
    deps.report("progress_error", errClass(e));
    return json(500, { error: "server_error" });
  }
}

export async function handlePut(
  req: Request,
  rawTopicId: string,
  deps: ProgressDeps,
): Promise<Response> {
  const g = await writeGuard(req, deps);
  if (g instanceof Response) return g;
  const topic = TopicIdParamSchema.safeParse(rawTopicId);
  const body = SetProgressBodySchema.safeParse(g.body);
  if (!topic.success || !body.success) return json(400, { error: "invalid_request" });
  if (!(await deps.limit("put", g.a.membershipId))) return empty(429);
  try {
    const known = await deps.knownTopics([topic.data]);
    if (!known.includes(topic.data)) return json(404, { error: "unknown_topic" });
    const now = deps.now();
    const { membershipId } = g.a;
    const row = await withTenant(g.a.tenantId, async (tx) => {
      await tx.upsert(
        progress,
        { tenantId: g.a.tenantId, membershipId, topicId: topic.data, state: body.data.state },
        {
          target: [progress.membershipId, progress.topicId],
          set: { state: body.data.state, updatedAt: now },
          setWhere: sql`${progress.state} is distinct from excluded.state`,
        },
      );
      const cur = await tx
        .from(progress)
        .where(and(eq(progress.membershipId, membershipId), eq(progress.topicId, topic.data))!);
      return cur[0];
    });
    deps.report("progress_set");
    return json(200, toRow(row ?? { topicId: topic.data, state: body.data.state, updatedAt: now }));
  } catch (e) {
    deps.report("progress_error", errClass(e));
    return json(500, { error: "server_error" });
  }
}

export async function handleImport(req: Request, deps: ProgressDeps): Promise<Response> {
  const g = await writeGuard(req, deps);
  if (g instanceof Response) return g;
  const body = ImportBodySchema.safeParse(g.body);
  if (!body.success) return json(400, { error: "invalid_request" });
  if (!(await deps.limit("import", g.a.membershipId))) return empty(429);
  try {
    const entries = Object.entries(body.data.topics);
    const known = new Set(
      filterKnownTopics(
        entries.map(([id]) => id),
        new Set(await deps.knownTopics(entries.map(([id]) => id))),
      ),
    );
    const now = deps.now();
    const { membershipId } = g.a;
    const result = await withTenant(g.a.tenantId, async (tx) => {
      // The marker and the inserts share one transaction: a failure rolls the marker back so the learner can retry.
      const won = await tx
        .update(memberships)
        .set({ progressImportedAt: now })
        .where(and(eq(memberships.id, membershipId), isNull(memberships.progressImportedAt))!);
      if (won.length === 0) return { imported: 0, alreadyImported: true };
      const inserted = await tx.insertIgnore(
        progress,
        entries
          .filter(([id]) => known.has(id))
          .map(([topicId, state]) => ({
            tenantId: g.a.tenantId,
            membershipId,
            topicId,
            state,
            updatedAt: now,
          })),
      );
      return { imported: inserted.length, alreadyImported: false };
    });
    deps.report("progress_imported");
    return json(200, result);
  } catch (e) {
    deps.report("progress_error", errClass(e));
    return json(500, { error: "server_error" });
  }
}
