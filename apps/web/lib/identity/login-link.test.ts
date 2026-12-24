import { describe, expect, it, vi } from "vitest";
import {
  handleLogout,
  handleLogoutAll,
  handleRequestLink,
  handleVerify,
  type RequestDeps,
  type VerifyDeps,
} from "./login-link";
import { generateToken, hashToken } from "./tokens";

const ORIGIN = "https://app.example.test";
const at = String.fromCharCode(64);
const mail = (n: string) => `${n}${at}example.test`;
const tenant = { tenantId: "11111111-1111-4111-8111-111111111111", slug: "acme" };
const NOW = new Date("2026-01-01T00:00:00Z");

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

function reqDeps(over: Partial<RequestDeps> & { member?: boolean } = {}) {
  const sent: { to: string[]; subject: string; text: string }[] = [];
  const pending: (() => Promise<void>)[] = [];
  const deps: RequestDeps = {
    now: () => NOW,
    appOrigin: ORIGIN,
    clientIp: () => "1.2.3.4",
    report: vi.fn(),
    limitEmail: () => true,
    limitIp: () => true,
    store: {
      findActiveMember: async () =>
        over.member ? { membershipId: "m", userId: "u", orgName: "Acme" } : null,
      issueToken: vi.fn(async () => undefined),
    },
    mailer: { send: async (m) => void sent.push(m) },
    after: (fn) => void pending.push(fn),
    ...over,
  };
  return { deps, sent, flush: () => Promise.all(pending.map((f) => f())) };
}

async function snapshot(res: Response) {
  return { status: res.status, body: await res.text(), headers: [...res.headers].sort() };
}

describe("handleRequestLink", () => {
  const body = { email: mail("Pat") };
  it("answers byte-identically for known, unknown, deactivated and over-limit", async () => {
    const known = reqDeps({ member: true });
    const unknown = reqDeps({ member: false });
    const limited = reqDeps({ member: true, limitEmail: () => false });
    const failedStore = reqDeps({
      store: {
        findActiveMember: async () => {
          throw new Error("db");
        },
        issueToken: async () => undefined,
      },
    });
    const snaps = await Promise.all(
      [known, unknown, limited, failedStore].map(async (r) =>
        snapshot(await handleRequestLink(post("/t/acme/auth/request", body), tenant, r.deps)),
      ),
    );
    for (const s of snaps) expect(s).toEqual(snaps[0]);
    expect(snaps[0]!.status).toBe(202);
    expect(snaps[0]!.body).toBe('{"ok":true}');
    await known.flush();
    expect(known.sent).toHaveLength(1);
    expect(known.sent[0]!.to).toEqual([mail("pat")]);
    expect(known.sent[0]!.text).toContain(`${ORIGIN}/t/acme/login/verify#t=`);
    await Promise.all([unknown.flush(), limited.flush()]);
    expect(unknown.sent).toHaveLength(0);
    expect(limited.sent).toHaveLength(0);
  });
  it("moves both counters even when the first is over the limit", async () => {
    const email = vi.fn(() => false);
    const ip = vi.fn(() => true);
    await handleRequestLink(
      post("/x", body),
      tenant,
      reqDeps({ limitEmail: email, limitIp: ip }).deps,
    );
    expect(email).toHaveBeenCalledOnce();
    expect(ip).toHaveBeenCalledOnce();
  });
  it("a mailer failure does not change the response", async () => {
    const r = reqDeps({
      member: true,
      mailer: {
        send: async () => {
          throw new Error("smtp");
        },
      },
    });
    const res = await handleRequestLink(post("/x", body), tenant, r.deps);
    await r.flush();
    expect(res.status).toBe(202);
    expect(r.deps.report).toHaveBeenCalledWith("mail_failed", "Error");
  });
  it("stores only the hash, never the raw token", async () => {
    const r = reqDeps({ member: true });
    await handleRequestLink(post("/x", body), tenant, r.deps);
    await r.flush();
    const stored = (r.deps.store.issueToken as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      hash: string;
    };
    const token = /#t=(\S+)/.exec(r.sent[0]!.text)![1]!;
    expect(stored.hash).toBe(hashToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
  });
  it("rejects a foreign origin (403 empty), non-JSON (415) and a malformed body (400)", async () => {
    const r = reqDeps();
    const bad = await handleRequestLink(
      post("/x", body, { origin: "https://evil.example.test" }),
      tenant,
      r.deps,
    );
    expect(bad.status).toBe(403);
    expect(await bad.text()).toBe("");
    const form = new Request(`${ORIGIN}/x`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "text/plain" },
      body: "a",
    });
    expect((await handleRequestLink(form, tenant, r.deps)).status).toBe(415);
    expect((await handleRequestLink(post("/x", { email: "nope" }), tenant, r.deps)).status).toBe(
      400,
    );
    expect(
      (await handleRequestLink(post("/x", { email: mail("a"), extra: 1 }), tenant, r.deps)).status,
    ).toBe(400);
  });
});

describe("handleVerify", () => {
  const { token } = generateToken();
  const mk = (over: Partial<VerifyDeps> = {}): VerifyDeps => ({
    now: () => NOW,
    appOrigin: ORIGIN,
    clientIp: () => "1.2.3.4",
    report: vi.fn(),
    dev: false,
    limitIp: () => true,
    redeem: async () => ({ membershipId: "m", userId: "u" }),
    openSession: async () => ({
      token: "S".repeat(43),
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    }),
    revokeByHash: vi.fn(async () => undefined),
    prune: vi.fn(async () => undefined),
    ...over,
  });
  it("sets the cookie and returns next on success", async () => {
    const res = await handleVerify(post("/t/acme/auth/verify", { token }), tenant, mk());
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toContain("__Host-laf-acme=");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, next: "/t/acme" });
  });
  it("same generic failure for unknown token, inactive membership and rate limit", async () => {
    const cases = [
      mk({ redeem: async () => null }),
      mk({ openSession: async () => null }),
      mk({ limitIp: () => false }),
    ];
    for (const d of cases) {
      const res = await handleVerify(post("/x", { token }), tenant, d);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_or_expired" });
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
  it("deletes a pre-existing cookie session first (no fixation)", async () => {
    const d = mk();
    await handleVerify(post("/x", { token }, { cookie: "__Host-laf-acme=oldtoken" }), tenant, d);
    expect(d.revokeByHash).toHaveBeenCalledWith(hashToken("oldtoken"));
  });
  it("rejects a malformed token without touching the store", async () => {
    const d = mk({ redeem: vi.fn() });
    const res = await handleVerify(post("/x", { token: "short" }), tenant, d);
    expect(res.status).toBe(400);
    expect(d.redeem).not.toHaveBeenCalled();
  });
});

describe("logout", () => {
  const d = () => ({
    now: () => NOW,
    appOrigin: ORIGIN,
    clientIp: () => "x",
    report: vi.fn(),
    dev: false,
    revokeByHash: vi.fn(async () => undefined),
    userIdForHash: vi.fn(async () => "u1"),
    revokeAllForUser: vi.fn(async () => undefined),
  });
  it("logout deletes this session and clears the cookie", async () => {
    const deps = d();
    const res = await handleLogout(post("/x", {}, { cookie: "__Host-laf-acme=abc" }), "acme", deps);
    expect(res.status).toBe(204);
    expect(deps.revokeByHash).toHaveBeenCalledWith(hashToken("abc"));
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
  });
  it("logout-all revokes every session of the user; 401 without a session", async () => {
    const deps = d();
    expect(
      (await handleLogoutAll(post("/x", {}, { cookie: "__Host-laf-acme=abc" }), "acme", deps))
        .status,
    ).toBe(204);
    expect(deps.revokeAllForUser).toHaveBeenCalledWith("u1");
    const anon = d();
    expect((await handleLogoutAll(post("/x", {}), "acme", anon)).status).toBe(401);
    expect(anon.revokeAllForUser).not.toHaveBeenCalled();
  });
});
