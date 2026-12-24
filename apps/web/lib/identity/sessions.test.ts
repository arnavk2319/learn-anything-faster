import { describe, expect, it } from "vitest";
import { LINK_TTL_MS, SESSION_LIFETIMES, TOUCH_INTERVAL_MS } from "./lifetimes";
import { evaluateSession, newSessionTimes, planTouch } from "./sessions";
import { generateToken, hashToken } from "./tokens";

const T0 = new Date("2026-01-01T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe.each(["learner", "tenant_admin"] as const)("session lifetimes (%s)", (role) => {
  const { absoluteMs, idleMs } = SESSION_LIFETIMES[role];
  it("expires at the idle limit and at the absolute limit", () => {
    const t = newSessionTimes(role, T0);
    expect(t.expiresAt.getTime() - T0.getTime()).toBe(absoluteMs);
    expect(evaluateSession(t, at(idleMs - 1))).toBe("valid");
    expect(evaluateSession(t, at(idleMs))).toBe("expired");
    expect(
      evaluateSession({ expiresAt: t.expiresAt, idleExpiresAt: t.expiresAt }, at(absoluteMs)),
    ).toBe("expired");
  });
  it("touch extends idle, is skipped within 5 minutes, and is capped at absolute", () => {
    const t = newSessionTimes(role, T0);
    const row = { lastSeenAt: T0, expiresAt: t.expiresAt };
    expect(planTouch(row, role, at(TOUCH_INTERVAL_MS - 1))).toBeNull();
    const early = planTouch(row, role, at(TOUCH_INTERVAL_MS))!;
    expect(early.idleExpiresAt.getTime()).toBe(at(TOUCH_INTERVAL_MS + idleMs).getTime());
    const late = planTouch(row, role, at(absoluteMs - 1000))!;
    expect(late.idleExpiresAt.getTime()).toBe(t.expiresAt.getTime());
  });
});

describe("tokens", () => {
  it("are 43 base64url chars, hash to 64 hex, and differ per call", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.token).not.toBe(b.token);
  });
  it("link TTL is 15 minutes", () => {
    expect(LINK_TTL_MS).toBe(15 * 60_000);
  });
});
