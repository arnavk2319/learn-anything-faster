import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type pg from "pg";

const DIR = join(process.cwd(), "apps/web/db/migrations");

/** Applies every up migration into `schema` (the files qualify tables as "public"). */
export async function applyUps(client: pg.PoolClient, schema: string): Promise<void> {
  const ups = readdirSync(DIR)
    .filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"))
    .sort();
  for (const f of ups) {
    const sql = readFileSync(join(DIR, f), "utf8").replaceAll('"public".', `"${schema}".`);
    for (const s of sql.split("--> statement-breakpoint")) if (s.trim()) await client.query(s);
  }
}
