// T-131: the runtime role must be unable to bypass or alter the isolation model (ADR-0021 s3).
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TABLE_REGISTRY } from "../../apps/web/db/table-registry";
import { closeAll, codeOf, isoAvailable, makePool, q, roleFlags, runtimeUrl } from "./helpers";

const AVAILABLE = isoAvailable();
let rt: pg.Pool;

beforeAll(() => {
  if (AVAILABLE) rt = makePool(runtimeUrl(), 2);
});
afterAll(closeAll);

describe.skipIf(!AVAILABLE)("runtime role", () => {
  it("is not superuser, not BYPASSRLS, owns no tables", async () => {
    const f = await roleFlags(rt);
    expect(f.rolsuper, "rolsuper").toBe(false);
    expect(f.rolbypassrls, "rolbypassrls").toBe(false);
    expect(f.owns_tables, "owns tables").toBe(false);
  });

  it("cannot create roles or databases and has no BYPASSRLS membership", async () => {
    const r = await rt.query(
      `select r.rolcreaterole, r.rolcreatedb, r.rolreplication,
         exists (select 1 from pg_auth_members m join pg_roles g on g.oid = m.roleid
                 where m.member = r.oid and (g.rolbypassrls or g.rolsuper)) as inherits_bypass
       from pg_roles r where r.rolname = current_user`,
    );
    expect(r.rows[0]).toEqual({
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      inherits_bypass: false,
    });
  });

  it("has no TRUNCATE (or other non-DML) privilege on any table, and truncate fails", async () => {
    for (const t of Object.keys(TABLE_REGISTRY)) {
      for (const priv of ["TRUNCATE", "REFERENCES", "TRIGGER"]) {
        const r = await rt.query("select has_table_privilege(current_user, $1, $2) as ok", [
          `public.${q(t)}`,
          priv,
        ]);
        expect(r.rows[0].ok, `${t} ${priv}`).toBe(false);
      }
      expect(await codeOf(rt, null, `truncate ${q(t)}`), `truncate ${t}`).toBe("42501");
    }
  });

  it("cannot run DDL", async () => {
    expect(await codeOf(rt, null, "create table iso_ddl_probe (id int)")).toBe("42501");
    expect(await codeOf(rt, null, "create schema iso_ddl_probe")).toBe("42501");
    for (const t of Object.keys(TABLE_REGISTRY)) {
      expect(
        await codeOf(rt, null, `alter table ${q(t)} disable row level security`),
        `alter ${t}`,
      ).toBe("42501");
      expect(await codeOf(rt, null, `drop table ${q(t)}`), `drop ${t}`).toBe("42501");
    }
    expect(await codeOf(rt, null, "create role iso_probe_role")).toBe("42501");
  });

  it("cannot switch to a more privileged role or change its own flags", async () => {
    expect(await codeOf(rt, null, "alter role current_user bypassrls")).toBe("42501");
    expect(await codeOf(rt, null, "set role postgres")).toBe("42501");
  });

  it("cannot disable RLS for its session", async () => {
    // row_security=off makes a query error when RLS would apply, never skip it.
    const code = await codeOf(rt, null, "set local row_security = off; select * from memberships");
    expect(code).not.toBe("none");
  });
});
