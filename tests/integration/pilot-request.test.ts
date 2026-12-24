import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientIp } from "../../apps/web/lib/forms/client-ip";
import { RATE_LIMIT, RATE_WINDOW_MS } from "../../apps/web/lib/forms/guard";
import { handlePilotRequest, type PilotDeps } from "../../apps/web/lib/forms/pilot";
import { createDbLimiter } from "../../apps/web/lib/forms/rate-limit-db";
import { formDbFromPg } from "../../apps/web/lib/forms/service";
import { closePool, dropSchema, isDbAvailable, resetSchema } from "./harness";

const URL =
  process.env.DATABASE_URL_TEST ?? "postgres://postgres:postgres@localhost:54329/laf_test";
const DIR = join(process.cwd(), "apps/web/db/migrations");
const BODY = {
  email: "buyer\x40example.test",
  company: "Acme",
  transition: "fs:ml",
  note: "",
  website: "",
};

describe.skipIf(!isDbAvailable())("POST /api/pilot-request handler", () => {
  let schema: string;
  let pool: pg.Pool;
  let sent: { to: string[]; subject: string; text: string }[];

  beforeAll(async () => {
    const r = await resetSchema();
    schema = r.schema;
    const file = readdirSync(DIR).find((f) => /^0002_.*\.sql$/.test(f) && !f.endsWith(".down.sql"));
    if (!file) throw new Error("rate_limits migration missing");
    const sqlText = readFileSync(join(DIR, file), "utf8").replaceAll('"public".', `"${schema}".`);
    for (const s of sqlText.split("--> statement-breakpoint"))
      if (s.trim()) await r.client.query(s);
    r.client.release();
    pool = new pg.Pool({ connectionString: URL, max: 5, options: `-c search_path=${schema}` });
  });
  afterAll(async () => {
    await pool.end();
    await dropSchema(schema);
    await closePool();
  });

  const deps = (): PilotDeps => ({
    mailer: {
      send: async (m) => {
        sent.push(m);
        return { id: "1" };
      },
    },
    inbox: "inbox\x40example.test",
    allowedTransitions: async () => ["fs:ml"],
    limiter: createDbLimiter(formDbFromPg(pool), RATE_LIMIT, RATE_WINDOW_MS, {
      random: () => 1,
    }),
    clientIp,
    report: () => undefined,
    windowMs: RATE_WINDOW_MS,
  });
  const post = (body: unknown, ip: string) =>
    new Request("http://localhost/api/pilot-request", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
        host: "localhost",
        "x-real-ip": ip,
      },
      body: JSON.stringify(body),
    });

  it("valid POST returns 200 and sends exactly one message to the inbox", async () => {
    sent = [];
    const res = await handlePilotRequest(post(BODY, "10.0.0.1"), deps());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toEqual(["inbox\x40example.test"]);
    expect(sent[0]?.subject).not.toContain(BODY.email);
  });

  it("honeypot-filled POST returns 200 but sends nothing and uses no limiter slot", async () => {
    sent = [];
    const res = await handlePilotRequest(
      post({ ...BODY, website: "http://spam" }, "10.0.0.2"),
      deps(),
    );
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
    const rows = await pool.query("select count(*)::int as n from rate_limits");
    const before = rows.rows[0].n;
    await handlePilotRequest(post({ ...BODY, website: "x" }, "10.0.0.2"), deps());
    expect((await pool.query("select count(*)::int as n from rate_limits")).rows[0].n).toBe(before);
  });

  it("rejects an unknown transition with 400 and sends nothing", async () => {
    sent = [];
    const res = await handlePilotRequest(post({ ...BODY, transition: "x:y" }, "10.0.0.3"), deps());
    expect(res.status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("rejects a cross-origin request", async () => {
    const req = post(BODY, "10.0.0.4");
    req.headers.set("origin", "http://evil.test");
    expect((await handlePilotRequest(req, deps())).status).toBe(403);
  });

  it("the 6th POST from one IP in the window returns 429 with retry-after", async () => {
    sent = [];
    const statuses: number[] = [];
    let last: Response | undefined;
    for (let i = 0; i < 6; i++) {
      last = await handlePilotRequest(post(BODY, "10.0.0.9"), deps());
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(last?.headers.get("retry-after")).toBeTruthy();
    expect(sent).toHaveLength(5);
  });

  it("returns 503 when no inbox is configured", async () => {
    const res = await handlePilotRequest(post(BODY, "10.0.0.5"), { ...deps(), inbox: undefined });
    expect(res.status).toBe(503);
  });
});
