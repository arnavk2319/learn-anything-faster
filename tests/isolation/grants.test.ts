// T-132: the runtime role holds exactly the grants the registry declares, and every anonymous write path works
// as that role (ADR-0021 s3/s5). The scratch role gets the real 0005 SQL (see global-setup.ts).
import { createHash } from "node:crypto";
import { join } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_REGISTRY, type Privilege } from "../../apps/web/db/table-registry";
import { drizzle } from "../../apps/web/lib/db/testing";
import { handleRoadmap } from "../../apps/web/lib/roadmap/http";
import { seedContent } from "../../scripts/lib/content/seed.ts";
import { validateContent } from "../../scripts/lib/content/validate.ts";
import { closeAll, codeOf, isoAvailable, makePool, ownerUrl, q, runtimeUrl } from "./helpers";
import { readFileSync } from "node:fs";

const AVAILABLE = isoAvailable();
const PRIVS: Privilege[] = ["select", "insert", "update", "delete"];
const GLOBAL_TABLES = Object.entries(TABLE_REGISTRY)
  .filter(([, e]) => e.class === "global")
  .map(([n]) => n);
let owner: pg.Pool;
let rt: pg.Pool;

beforeAll(() => {
  if (AVAILABLE) {
    owner = makePool(ownerUrl());
    rt = makePool(runtimeUrl(), 2);
  }
});
afterAll(closeAll);

const has = async (table: string, priv: string): Promise<boolean> =>
  (
    await rt.query("select has_table_privilege(current_user, $1, $2) as ok", [
      `public.${q(table)}`,
      priv.toUpperCase(),
    ])
  ).rows[0].ok as boolean;

describe.skipIf(!AVAILABLE)("runtime grants match the registry", () => {
  for (const [table, entry] of Object.entries(TABLE_REGISTRY)) {
    it(`${table}: table-level DML is exactly [${entry.runtime.join(", ")}]`, async () => {
      for (const p of PRIVS) {
        expect(await has(table, p), `${table} ${p}`).toBe(entry.runtime.includes(p));
      }
    });
  }

  for (const [table, entry] of Object.entries(TABLE_REGISTRY).filter(([, e]) => e.runtimeColumns)) {
    it(`${table}: UPDATE is limited to [${entry.runtimeColumns!.update.join(", ")}]`, async () => {
      const cols = await rt.query<{ attname: string; ok: boolean }>(
        `select a.attname, has_column_privilege(current_user, a.attrelid, a.attnum, 'UPDATE') as ok
         from pg_attribute a where a.attrelid = $1::regclass and a.attnum > 0 and not a.attisdropped`,
        [`public.${q(table)}`],
      );
      const allowed = entry.runtimeColumns!.update;
      for (const c of cols.rows) expect(c.ok, c.attname).toBe(allowed.includes(c.attname));
      expect(cols.rows.filter((c) => c.ok).length).toBe(allowed.length);
    });
  }

  it("only resources and organisations have runtimeColumns (so the checks above cover every column grant)", () => {
    expect(
      Object.entries(TABLE_REGISTRY)
        .filter(([, e]) => e.runtimeColumns)
        .map(([n]) => n)
        .sort(),
    ).toEqual(["organisations", "resources"]);
  });
});

describe.skipIf(!AVAILABLE)("catalog is read-only for the runtime role", () => {
  it("SELECT succeeds, INSERT, UPDATE and DELETE are permission denied (42501)", async () => {
    expect(await codeOf(rt, null, "select count(*) from topics")).toBe("none");
    expect(
      await codeOf(rt, null, "insert into topics (id, name, area, why) values ('x','x','x','x')"),
    ).toBe("42501");
    const cols: Record<string, string> = {
      roles: "id",
      topics: "id",
      topic_edges: "topic_id",
      role_topics: "role_id",
    };
    for (const [t, c] of Object.entries(cols)) {
      expect(await codeOf(rt, null, `update ${q(t)} set ${c} = ${c}`), `update ${t}`).toBe("42501");
      expect(await codeOf(rt, null, `delete from ${q(t)}`), `delete ${t}`).toBe("42501");
    }
    expect(await codeOf(rt, null, "delete from resources")).toBe("42501");
    expect(await codeOf(rt, null, "update resources set url = url")).toBe("42501");
    expect(await codeOf(rt, null, "update resources set title = title")).toBe("42501");
  });

  it("insert-only forms cannot be updated or deleted", async () => {
    for (const t of ["transition_requests", "resource_suggestions"]) {
      expect(await codeOf(rt, null, `update ${q(t)} set id = id`), t).toBe("42501");
      expect(await codeOf(rt, null, `delete from ${q(t)}`), t).toBe("42501");
    }
  });
});

describe.skipIf(!AVAILABLE)("anonymous write paths work as the runtime role", () => {
  const hash = createHash("sha256").update("iso-browser").digest("hex");
  let dbRt: ReturnType<typeof drizzle>;
  let restore: { id: string; status: string } | undefined;

  beforeAll(async () => {
    const { content, errors } = validateContent(join(process.cwd(), "content"));
    expect(errors).toEqual([]);
    const c = await owner.connect();
    try {
      await seedContent(c, content);
    } finally {
      c.release();
    }
    dbRt = drizzle(rt);
  });
  afterAll(async () => {
    // Global tables are empty in a fresh scratch DB; leave them that way for the other suites.
    if (AVAILABLE) {
      // `topics` is referenced by tenant-class `progress` (T-146): a cascading truncate would wipe the rows the
      // behaviour suite seeds in the same scratch DB. Empty every other global table, then drop only unreferenced topics.
      // Same for `roles`, referenced by tenant-class `path_assignments` (T-147).
      const rest = GLOBAL_TABLES.filter((t) => t !== "topics" && t !== "roles");
      await owner.query(`truncate ${rest.map(q).join(", ")} restart identity cascade`);
      await owner.query("delete from topics where id not in (select topic_id from progress)");
      await owner.query(
        "delete from roles where id not in (select from_role from path_assignments union select to_role from path_assignments)",
      );
    }
  });

  it("transition_requests and resource_suggestions insert with ON CONFLICT DO NOTHING", async () => {
    const mail = `iso${String.fromCharCode(64)}example.test`;
    const roles = (await rt.query<{ id: string }>("select id from roles order by id limit 2")).rows;
    const topic = (await rt.query<{ id: string }>("select id from topics order by id limit 1"))
      .rows[0]!;
    for (let i = 0; i < 2; i++) {
      await rt.query(
        "insert into transition_requests (from_role, to_role, email, kind) values ($1,$2,$3,'request') on conflict do nothing",
        [roles[0]!.id, roles[1]!.id, mail],
      );
      await rt.query(
        "insert into resource_suggestions (topic_id, url, note) values ($1,'https://example.com/iso',null) on conflict do nothing",
        [topic.id],
      );
    }
    expect((await rt.query("select count(*)::int as n from transition_requests")).rows[0].n).toBe(
      1,
    );
    expect((await rt.query("select count(*)::int as n from resource_suggestions")).rows[0].n).toBe(
      1,
    );
  });

  it("rate_limits upserts with RETURNING and prunes with DELETE", async () => {
    const up = `INSERT INTO rate_limits (key, window_start, count) VALUES ('iso', date_bin('1 minute'::interval, now(), 'epoch'), 1)
      ON CONFLICT (key, window_start) DO UPDATE SET count = rate_limits.count + 1 RETURNING count`;
    await rt.query(up);
    expect((await rt.query(up)).rows[0].count).toBe(2);
    await rt.query(
      `DELETE FROM rate_limits WHERE ctid IN (SELECT ctid FROM rate_limits WHERE window_start < now() - interval '1 hour' LIMIT 100)`,
    );
  });

  it("learn_feedback upserts, nulls old notes and deletes", async () => {
    const up = `INSERT INTO learn_feedback (track_id, target_kind, target_id, client_hash, rating, note)
      VALUES ('t','lesson','l',$1,4,'n') ON CONFLICT (track_id, target_kind, target_id, client_hash)
      DO UPDATE SET rating = EXCLUDED.rating, note = EXCLUDED.note, updated_at = now()`;
    await rt.query(up, [hash]);
    await rt.query(up, [hash]);
    await rt.query(
      `UPDATE learn_feedback SET note = NULL WHERE ctid IN (SELECT ctid FROM learn_feedback
       WHERE note IS NOT NULL AND updated_at < now() - interval '180 days' LIMIT 100)`,
    );
    await rt.query(
      "DELETE FROM learn_feedback WHERE track_id='t' AND target_kind='lesson' AND target_id='l' AND client_hash=$1",
      [hash],
    );
  });

  it("the link-check cron updates status and last_checked_at only", async () => {
    const first = (
      await rt.query<{ id: string; status: string }>("select id, status from resources limit 1")
    ).rows[0]!;
    const id = first.id;
    restore = first;
    await rt.query(
      "update resources set status = 'dead'::resource_status, last_checked_at = now() where id = $1",
      [id],
    );
    await rt.query("update resources set last_checked_at = now() where id = $1", [id]);
    expect(
      await codeOf(rt, null, "update resources set url = 'https://x.test' where id = $1", [id]),
    ).toBe("42501");
  });

  it("GET /api/roadmap through the runtime role is byte-identical to the committed snapshot", async () => {
    // The cron test flipped one resource; put it back so the output matches the seeded content.
    await owner.query("update resources set status = $2 where id = $1", [
      restore!.id,
      restore!.status,
    ]);
    const r = await handleRoadmap(
      new Request("http://x/api/roadmap?from=full-stack-engineer&to=ml-engineer"),
      async () => dbRt,
    );
    expect(await r.text()).toBe(
      readFileSync(join(process.cwd(), "tests/fixtures/roadmap-fullstack-to-ml.json"), "utf8"),
    );
  });
});
