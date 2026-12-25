import { describe, expect, it } from "vitest";
import {
  AccentColorSchema,
  PutBrandingBodySchema,
  brandingErrorCode,
  sanitizeBranding,
} from "./branding-schemas";

describe("AccentColorSchema", () => {
  it("lowercases and trims", () => {
    expect(AccentColorSchema.parse("  #1D3B2A ")).toBe("#1d3b2a");
  });
  it.each(["#fff", "red", "rgb(0,0,0)", "#fff;x", "#12345", "#gggggg", ""])("rejects %s", (v) => {
    const r = AccentColorSchema.safeParse(v);
    expect(r.success).toBe(false);
  });
  it("#ffff00 is low_contrast", () => {
    const r = AccentColorSchema.safeParse("#ffff00");
    expect(r.success ? "" : r.error.issues.map((i) => i.message)).toEqual(["low_contrast"]);
  });
});

describe("PutBrandingBodySchema", () => {
  const ok = { logoUrl: "https://cdn.acme.com/a.png", accentColor: "#1d3b2a" };
  it("accepts a body and null clears", () => {
    expect(PutBrandingBodySchema.parse(ok)).toEqual(ok);
    expect(PutBrandingBodySchema.parse({ logoUrl: null, accentColor: null })).toEqual({
      logoUrl: null,
      accentColor: null,
    });
  });
  it("normalises the logo href", () => {
    expect(
      PutBrandingBodySchema.parse({ ...ok, logoUrl: " https://CDN.acme.com./a.png " }).logoUrl,
    ).toBe("https://cdn.acme.com/a.png");
  });
  it.each([{ tenantId: "x" }, { slug: "x" }, { name: "x" }])("is strict: %j", (extra) => {
    expect(PutBrandingBodySchema.safeParse({ ...ok, ...extra }).success).toBe(false);
  });
  it("both keys are required", () => {
    expect(PutBrandingBodySchema.safeParse({ logoUrl: null }).success).toBe(false);
  });
  it("maps errors to field-level codes", () => {
    const code = (b: unknown) => {
      const r = PutBrandingBodySchema.safeParse(b);
      return r.success ? "ok" : brandingErrorCode(r.error);
    };
    expect(code({ ...ok, logoUrl: "http://acme.com/a.png" })).toBe("invalid_logo_url");
    expect(code({ ...ok, accentColor: "red" })).toBe("invalid_accent");
    expect(code({ ...ok, accentColor: "#ffff00" })).toBe("low_contrast");
    expect(code({ ...ok, tenantId: "x" })).toBe("invalid_body");
    expect(code("nope")).toBe("invalid_body");
  });
});

describe("sanitizeBranding (render-time fallback)", () => {
  it("keeps canonical valid values", () => {
    expect(
      sanitizeBranding({ logoUrl: "https://cdn.acme.com/a.png", accentColor: "#1d3b2a" }),
    ).toEqual({ logoUrl: "https://cdn.acme.com/a.png", accentColor: "#1d3b2a" });
  });
  it("drops stale or out-of-band values field by field", () => {
    expect(sanitizeBranding({ logoUrl: "http://acme.com/a.png", accentColor: "#ffff00" })).toEqual({
      logoUrl: null,
      accentColor: null,
    });
    expect(
      sanitizeBranding({ logoUrl: "https://127.0.0.1/a.png", accentColor: "#1d3b2a" }),
    ).toEqual({ logoUrl: null, accentColor: "#1d3b2a" });
    expect(sanitizeBranding({ logoUrl: null, accentColor: "#1D3B2A" }).accentColor).toBeNull();
    expect(sanitizeBranding({}).logoUrl).toBeNull();
  });
});
