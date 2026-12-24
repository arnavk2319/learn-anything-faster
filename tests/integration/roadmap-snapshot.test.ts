// T-132: GET /api/roadmap output for the one curated pair is byte-identical across the db/grant refactor.
// The fixture is the raw response body text captured from the real content/ (SNAPSHOT_WRITE=1 rewrites it).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drizzle } from "../../apps/web/lib/db/testing";
import { handleRoadmap } from "../../apps/web/lib/roadmap/http";
import { seedContent } from "../../scripts/lib/content/seed.ts";
import { validateContent } from "../../scripts/lib/content/validate.ts";
import { closePool, dropSchema, isDbAvailable, resetSchema } from "./harness";
import { applyUps } from "./snapshot-helpers";

const FIXTURE = join(process.cwd(), "tests/fixtures/roadmap-fullstack-to-ml.json");
const QS = "from=full-stack-engineer&to=ml-engineer";

describe.skipIf(!isDbAvailable())("roadmap response snapshot", () => {
  let client: pg.PoolClient;
  let schema: string;

  beforeAll(async () => {
    ({ client, schema } = await resetSchema());
    await applyUps(client, schema);
    const { content, errors } = validateContent(join(process.cwd(), "content"));
    expect(errors).toEqual([]);
    await seedContent(client, content);
  });
  afterAll(async () => {
    client.release();
    await dropSchema(schema);
    await closePool();
  });

  it("matches the committed body text exactly", async () => {
    const r = await handleRoadmap(new Request(`http://x/api/roadmap?${QS}`), async () =>
      drizzle(client),
    );
    expect(r.status).toBe(200);
    const text = await r.text();
    if (process.env.SNAPSHOT_WRITE === "1" && !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
    expect(text).toBe(readFileSync(FIXTURE, "utf8"));
  });
});
