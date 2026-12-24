import { describe, expect, it } from "vitest";
import {
  clearSessionCookie,
  cookieName,
  isDevCookieMode,
  readCookie,
  serializeSessionCookie,
} from "./cookie";

const exp = new Date("2026-01-31T00:00:00Z");
const now = new Date("2026-01-01T00:00:00Z");

describe("session cookie", () => {
  it("production: __Host- name, Secure, HttpOnly, SameSite=Lax, Path=/, no Domain", () => {
    const c = serializeSessionCookie("acme", "tok", exp, { dev: false, now });
    expect(c.startsWith("__Host-laf-acme=tok;")).toBe(true);
    for (const a of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=2592000"])
      expect(c).toContain(a);
    expect(c).not.toMatch(/Domain/i);
  });
  it("clear cookie keeps the same attributes with Max-Age=0", () => {
    const c = clearSessionCookie("acme", { dev: false });
    expect(c.startsWith("__Host-laf-acme=;")).toBe(true);
    for (const a of ["Secure", "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"])
      expect(c).toContain(a);
    expect(c).not.toMatch(/Domain/i);
  });
  it("dev variant is unreachable under NODE_ENV=production", () => {
    expect(isDevCookieMode({ NODE_ENV: "production" })).toBe(false);
    expect(isDevCookieMode({ NODE_ENV: "development" })).toBe(true);
    expect(cookieName("acme", isDevCookieMode({ NODE_ENV: "production" }))).toBe("__Host-laf-acme");
    expect(serializeSessionCookie("acme", "t", exp, { dev: true, now })).not.toContain("Secure");
  });
  it("reads one cookie by name", () => {
    expect(readCookie("a=1; __Host-laf-acme=xyz; b=2", "__Host-laf-acme")).toBe("xyz");
    expect(readCookie("a=1", "__Host-laf-acme")).toBeNull();
    expect(readCookie(null, "x")).toBeNull();
  });
});
