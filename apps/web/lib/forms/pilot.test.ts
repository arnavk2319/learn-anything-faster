import { describe, expect, it } from "vitest";
import { OTHER_TRANSITION, pilotRequestSchema } from "./pilot";

const ok = { email: "a\x40example.test", company: "Acme", transition: "fs:ml", note: "" };
const schema = pilotRequestSchema(["fs:ml"]);

describe("pilotRequestSchema", () => {
  it("accepts a valid request and normalises email and empty note", () => {
    const r = schema.parse({ ...ok, email: "  A\x40Example.TEST " });
    expect(r.email).toBe("a\x40example.test");
    expect(r.note).toBeNull();
  });
  it("accepts 'other' and a note of exactly 500 characters", () => {
    expect(
      schema.safeParse({ ...ok, transition: OTHER_TRANSITION, note: "x".repeat(500) }).success,
    ).toBe(true);
  });
  it("rejects an invalid email", () => {
    expect(schema.safeParse({ ...ok, email: "nope" }).success).toBe(false);
  });
  it("rejects an empty company", () => {
    expect(schema.safeParse({ ...ok, company: "   " }).success).toBe(false);
  });
  it("rejects a note over 500 characters", () => {
    expect(schema.safeParse({ ...ok, note: "x".repeat(501) }).success).toBe(false);
  });
  it("rejects an unknown transition", () => {
    expect(schema.safeParse({ ...ok, transition: "a:b" }).success).toBe(false);
  });
});
