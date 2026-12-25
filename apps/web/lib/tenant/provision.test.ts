import { describe, expect, it } from "vitest";
import { runCli, type CliDeps } from "./cli";
import { CODE_LIFE_MS, proveIdentity, type ProofDeps } from "./platform-admin";
import { validateProvisionInput } from "./provision";

const em = (u: string) => `${u}${String.fromCharCode(64)}example.test`;
const PG = `postgres://u:pw-secret${String.fromCharCode(64)}`;
const ok = { slug: "acme-co", name: "Acme", adminEmail: em("a") };

describe("validateProvisionInput", () => {
  it("accepts a good input and lowercases the email", () => {
    const r = validateProvisionInput({ ...ok, adminEmail: em("A") });
    expect(r).toMatchObject({ ok: true, value: { slug: "acme-co", adminEmail: em("a") } });
  });
  it.each(["admin", "t", "for-teams", "api", "www"])("rejects reserved %s", (slug) => {
    const r = validateProvisionInput({ ...ok, slug });
    expect(r.ok).toBe(false);
  });
  it.each(["Acme", "a b", "ac--me", "ab", "a".repeat(64), "-acme", "acme-"])(
    "rejects malformed %s",
    (slug) => {
      const r = validateProvisionInput({ ...ok, slug });
      expect(r.ok).toBe(false);
    },
  );
  it("rejects control characters, empty name and a bad email", () => {
    expect(validateProvisionInput({ ...ok, name: "bad\nname" }).ok).toBe(false);
    expect(validateProvisionInput({ ...ok, name: "  " }).ok).toBe(false);
    expect(validateProvisionInput({ ...ok, adminEmail: "nope" }).ok).toBe(false);
  });
  it("names the rule in the message", () => {
    expect(validateProvisionInput({ ...ok, slug: "admin" })).toMatchObject({
      message: 'slug "admin" is reserved',
    });
  });
});

function proof(over: Partial<ProofDeps> = {}) {
  const sent: string[] = [];
  let t = 0;
  const lines: (string | null)[] = [];
  const d: ProofDeps = {
    env: em("owner"),
    isTTY: true,
    now: () => new Date(t),
    random: () => 42,
    mailer: { send: async (m) => void sent.push(m.text) },
    readLine: async () => lines.shift() ?? null,
    ...over,
  };
  return { d, sent, lines, tick: (ms: number) => (t += ms) };
}

describe("proveIdentity", () => {
  it("rejects missing and malformed email without sending", async () => {
    const a = proof({ env: undefined });
    expect(await proveIdentity(a.d)).toEqual({ ok: false, reason: "no_email" });
    const b = proof({ env: "nope" });
    expect(await proveIdentity(b.d)).toEqual({ ok: false, reason: "bad_email" });
    expect(a.sent.length + b.sent.length).toBe(0);
  });
  it("refuses without a terminal", async () => {
    const p = proof({ isTTY: false });
    expect(await proveIdentity(p.d)).toEqual({ ok: false, reason: "no_tty" });
    expect(p.sent).toHaveLength(0);
  });
  it("accepts the right code, padded to six digits, with one mail", async () => {
    const p = proof();
    p.lines.push("000042");
    expect(await proveIdentity(p.d)).toMatchObject({ ok: true });
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0]).toContain("000042");
  });
  it("fails after three wrong codes", async () => {
    const p = proof();
    p.lines.push("1", "2", "3", "000042");
    expect(await proveIdentity(p.d)).toEqual({ ok: false, reason: "wrong_code" });
  });
  it("fails when the code is older than ten minutes", async () => {
    const p = proof();
    p.lines.push("000042");
    const orig = p.d.readLine;
    p.d.readLine = async (x) => {
      p.tick(CODE_LIFE_MS + 1);
      return orig(x);
    };
    expect(await proveIdentity(p.d)).toEqual({ ok: false, reason: "expired" });
  });
});

function cli(env: Record<string, string | undefined>, over: Partial<CliDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const sent: string[] = [];
  const lines: string[] = [];
  const deps: CliDeps = {
    env,
    provision: {
      now: () => new Date(),
      newId: () => "00000000-0000-4000-8000-000000000001",
      appOrigin: "http://localhost:3000",
      mailer: { send: async () => undefined },
    },
    proof: {
      isTTY: true,
      now: () => new Date(),
      random: () => 123456,
      mailer: { send: async (m) => void sent.push(m.text) },
      readLine: async () => lines.shift() ?? null,
    },
    assertRole: async () => undefined,
    ...over,
  };
  const io = { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) };
  return { deps, io, out, err, sent, lines };
}
const local = {
  DATABASE_URL_RUNTIME: `${PG}localhost:5432/db`,
  PLATFORM_ADMIN_EMAIL: em("owner"),
};
const args = ["create", "--slug", "acme-co", "--name", "Acme", "--admin-email", em("a")];

describe("runCli", () => {
  it("dry run touches nothing and needs no env", async () => {
    const c = cli({});
    expect(await runCli([...args, "--dry-run"], c.io, c.deps)).toBe(0);
    expect(c.sent).toHaveLength(0);
  });
  it("rejects unknown flags and commands", async () => {
    const c = cli(local);
    expect(await runCli([...args, "--force"], c.io, c.deps)).toBe(1);
    expect(await runCli(["drop"], c.io, c.deps)).toBe(1);
  });
  it("refuses a non-local host without ALLOW_PROD_PROVISIONING", async () => {
    const c = cli({ ...local, DATABASE_URL_RUNTIME: `${PG}db.example.test/x` });
    expect(await runCli(args, c.io, c.deps)).toBe(1);
    expect(c.sent).toHaveLength(0);
  });
  it("exits 4 with no terminal", async () => {
    const c = cli(local);
    c.deps.proof.isTTY = false;
    expect(await runCli(args, c.io, c.deps)).toBe(4);
  });
  it("exits 4 when the admin email is the platform admin email", async () => {
    const c = cli(local);
    c.lines.push("123456");
    const a = ["create", "--slug", "acme-co", "--name", "Acme", "--admin-email", em("owner")];
    expect(await runCli(a, c.io, c.deps)).toBe(4);
  });
  it("prints only the error class for a driver error, never a URL, password or code", async () => {
    const c = cli(local, {
      assertRole: async () => {
        const e = new Error(`connect failed ${PG}localhost:5432/db 123456`);
        e.name = "FakeDriverError";
        throw e;
      },
    });
    c.lines.push("123456");
    expect(await runCli(args, c.io, c.deps)).toBe(1);
    const all = [...c.out, ...c.err].join("\n");
    expect(all).toContain("FakeDriverError");
    for (const s of ["postgres://", "pw-secret", "123456"]) expect(all).not.toContain(s);
  });
});
