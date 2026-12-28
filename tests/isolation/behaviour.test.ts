// T-131: behaviour tests generated from the table registry, run as the non-bypass runtime role against real Postgres.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_REGISTRY } from "../../apps/web/db/table-registry";
import {
  assertNonBypassRole,
  closeAll,
  codeOf,
  columnsOf,
  inTenantTx,
  isoAvailable,
  makePool,
  makeValues,
  ownerUrl,
  primaryKey,
  q,
  runtimeUrl,
  seedTwoTenants,
  type Ctx,
  type Row,
} from "./helpers";

const AVAILABLE = isoAvailable();
const TENANT_TABLES = Object.entries(TABLE_REGISTRY)
  .filter(([, e]) => e.class === "tenant")
  .map(([n, e]) => ({ name: n, key: e.tenantKey ?? "tenant_id" }));

let owner: pg.Pool;
let rt: pg.Pool;
let ctx: Ctx;
let A = "";
let B = "";

beforeAll(async () => {
  if (!AVAILABLE) return;
  owner = makePool(ownerUrl());
  rt = makePool(runtimeUrl(), 5);
  await assertNonBypassRole(rt); // fails the whole file when run as a superuser/BYPASSRLS/owner role
  ctx = { owner, seeded: new Map() };
  ({ A, B } = await seedTwoTenants(ctx));
});
afterAll(closeAll);

const seededRow = (tenant: string, table: string): Row => ctx.seeded.get(tenant)!.get(table)!;

describe.skipIf(!AVAILABLE)(
  "control: the owner sees every tenant (so the policies are what filter)",
  () => {
    it.each(TENANT_TABLES)("$name", async ({ name, key }) => {
      const r = await owner.query(
        `select ${q(key)} as k from ${q(name)} where ${q(key)} = any($1)`,
        [[A, B]],
      );
      expect(new Set(r.rows.map((x) => x.k))).toEqual(new Set([A, B]));
    });
  },
);

describe.skipIf(!AVAILABLE).each(TENANT_TABLES)("tenant table $name", ({ name, key }) => {
  it("A selects only its own rows, never B's", async () => {
    const rows = await inTenantTx(
      rt,
      A,
      async (c) => (await c.query(`select * from ${q(name)}`)).rows as Row[],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r[key] === A)).toBe(true);
    const pk = await primaryKey(owner, name);
    const byPk = await inTenantTx(
      rt,
      A,
      async (c) =>
        (await c.query(`select 1 from ${q(name)} where ${q(pk)} = $1`, [seededRow(B, name)[pk]]))
          .rowCount,
    );
    expect(byPk).toBe(0);
  });

  it("A cannot insert a row for B (WITH CHECK)", async () => {
    const values = await makeValues(ctx, name, B);
    if (key === "id") values.id = randomUUID();
    const cols = Object.keys(values);
    const code = await codeOf(
      rt,
      A,
      `insert into ${q(name)} (${cols.map(q).join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`,
      cols.map((c) => values[c]),
    );
    expect(code).toBe("42501");
  });

  it("A cannot update B's row, nor move its own row to B", async () => {
    const pk = await primaryKey(owner, name);
    const touch = (await columnsOf(owner, name)).find(
      (c) =>
        c.name !== pk &&
        c.name !== key &&
        !c.fkTable &&
        (TABLE_REGISTRY[name]?.runtimeColumns?.update.includes(c.name) ?? true),
    );
    const before = (
      await owner.query(`select * from ${q(name)} where ${q(pk)} = $1`, [seededRow(B, name)[pk]])
    ).rows[0];
    const n = await inTenantTx(rt, A, async (c) => {
      const sql = touch
        ? `update ${q(name)} set ${q(touch.name)} = ${q(touch.name)} where ${q(pk)} = $1`
        : `update ${q(name)} set ${q(pk)} = ${q(pk)} where ${q(pk)} = $1`;
      return (await c.query(sql, [seededRow(B, name)[pk]])).rowCount;
    });
    expect(n).toBe(0);
    // Whole-table update only ever touches A's rows (column-limited tables update an allowed column, T-152).
    const setCol = TABLE_REGISTRY[name]?.runtimeColumns?.update[0] ?? pk;
    const all = await inTenantTx(
      rt,
      A,
      async (c) =>
        (
          await c.query(
            `update ${q(name)} set ${q(setCol)} = ${q(setCol)} returning ${q(key)} as k`,
          )
        ).rows,
      "rollback",
    );
    expect(all.every((r) => r.k === A)).toBe(true);
    expect(
      (await owner.query(`select * from ${q(name)} where ${q(pk)} = $1`, [seededRow(B, name)[pk]]))
        .rows[0],
    ).toEqual(before);
    // Moving A's row into B is rejected by WITH CHECK (23503 if the FK fires first on a tenant root).
    const move = await codeOf(rt, A, `update ${q(name)} set ${q(key)} = $1 where ${q(pk)} = $2`, [
      key === "id" ? randomUUID() : B,
      seededRow(A, name)[pk],
    ]);
    expect(["42501", "23503"]).toContain(move);
  });

  it("A cannot delete B's row", async () => {
    const pk = await primaryKey(owner, name);
    const n = await inTenantTx(
      rt,
      A,
      async (c) =>
        (await c.query(`delete from ${q(name)} where ${q(pk)} = $1`, [seededRow(B, name)[pk]]))
          .rowCount,
    );
    expect(n).toBe(0);
    const still = await owner.query(`select 1 from ${q(name)} where ${q(pk)} = $1`, [
      seededRow(B, name)[pk],
    ]);
    expect(still.rowCount).toBe(1);
  });

  it("a reference to another tenant's parent row is rejected", async () => {
    const cols = await columnsOf(owner, name);
    const parents = cols.filter(
      (c) =>
        c.fkTable &&
        TABLE_REGISTRY[c.fkTable]?.class === "tenant" &&
        c.name !== key &&
        c.fkTable !== name,
    );
    // The tenant key itself referencing another tenant is covered by the insert test above.
    for (const p of parents) {
      const values = await makeValues(ctx, name, A);
      values[p.name] = seededRow(B, p.fkTable!)[p.fkCol!];
      const cs = Object.keys(values);
      const code = await codeOf(
        rt,
        A,
        `insert into ${q(name)} (${cs.map(q).join(",")}) values (${cs.map((_, i) => `$${i + 1}`).join(",")})`,
        cs.map((c) => values[c]),
      );
      expect(code, `${name}.${p.name} -> ${p.fkTable}`).not.toBe("none");
    }
  });

  it("without a tenant set, queries fail with 22P02 instead of returning rows", async () => {
    expect(await codeOf(rt, null, `select * from ${q(name)}`)).toBe("22P02");
    expect(await codeOf(rt, "", `select * from ${q(name)}`)).toBe("22P02");
    expect(await codeOf(rt, null, `delete from ${q(name)}`)).toBe("22P02");
  });

  it("200 concurrent mixed-tenant transactions over a 5-connection pool leak nothing", async () => {
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => {
        const id = i % 2 === 0 ? A : B;
        return inTenantTx(rt, id, async (c) => {
          await c.query("select pg_sleep(0.001)");
          const rows = (await c.query(`select ${q(key)} as k from ${q(name)}`)).rows;
          return { id, keys: rows.map((r) => r.k as string) };
        });
      }),
    );
    for (const r of results) {
      expect(r.keys.length).toBeGreaterThan(0);
      expect(r.keys.every((k) => k === r.id)).toBe(true);
    }
  });
});

describe.skipIf(!AVAILABLE)("pooled connections carry no tenant", () => {
  it.each(["commit", "rollback"] as const)(
    "after %s the setting reads as empty on a reused connection",
    async (finish) => {
      const one = makePool(runtimeUrl(), 1);
      await inTenantTx(one, A, async () => undefined, finish);
      const r = await one.query("select current_setting('app.tenant_id') as v");
      expect(r.rows[0].v).toBe("");
      for (const { name } of TENANT_TABLES) {
        expect(await codeOf(one, null, `select * from ${q(name)}`), name).toBe("22P02");
      }
    },
  );

  it("a failed statement rolls back and the next borrower still has no tenant", async () => {
    const one = makePool(runtimeUrl(), 1);
    await expect(inTenantTx(one, A, (c) => c.query("select 1/0"))).rejects.toMatchObject({
      code: "22012",
    });
    const r = await one.query("select current_setting('app.tenant_id') as v");
    expect(r.rows[0].v).toBe("");
  });

  it("session-level set_config(..., false) is the leak the suite would catch (control)", async () => {
    const one = makePool(runtimeUrl(), 1);
    await one.query("select set_config('app.tenant_id', $1, false)", [A]);
    const r = await one.query("select current_setting('app.tenant_id') as v");
    expect(r.rows[0].v).toBe(A); // a leak: why the static guard forbids it
    await one.query("select set_config('app.tenant_id', '', false)");
  });
});

describe.skipIf(!AVAILABLE)("guard: the suite refuses a bypass role", () => {
  it("assertNonBypassRole throws for the owner (superuser) connection", async () => {
    await expect(assertNonBypassRole(owner)).rejects.toThrow(/SUPERUSER/);
  });
  it("assertNonBypassRole passes for the runtime role", async () => {
    await expect(assertNonBypassRole(rt)).resolves.toBeUndefined();
  });
});
