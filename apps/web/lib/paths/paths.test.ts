import { describe, expect, it, vi } from "vitest";

// service.ts imports the graph package only for roadmap building; the curated-pair rule under test does not need it.
vi.mock("@laf/graph", () => ({}));

import { AssignPathBodySchema, checkAssignable } from "./schemas";

const live = (id: string) => ({ id, status: "live" });

describe("AssignPathBodySchema", () => {
  it("accepts a distinct slug pair and strips forged keys", () => {
    const r = AssignPathBodySchema.parse({
      from: "full-stack-engineer",
      to: "ml-engineer",
      tenantId: "x",
      assignedByMembershipId: "y",
    });
    expect(r).toEqual({ from: "full-stack-engineer", to: "ml-engineer" });
  });
  it("rejects the same role, bad slugs and missing fields", () => {
    expect(AssignPathBodySchema.safeParse({ from: "a", to: "a" }).success).toBe(false);
    expect(AssignPathBodySchema.safeParse({ from: "A b", to: "c" }).success).toBe(false);
    expect(AssignPathBodySchema.safeParse({ from: "a" }).success).toBe(false);
    expect(AssignPathBodySchema.safeParse({ from: "a", to: "x".repeat(101) }).success).toBe(false);
  });
});

describe("checkAssignable", () => {
  it("accepts two live roles when the target requires a topic", () => {
    expect(checkAssignable(live("a"), live("b"), 2)).toBe(true);
  });
  it("rejects unknown, not live, no topics and same id", () => {
    expect(checkAssignable(undefined, live("b"), 2)).toBe(false);
    expect(checkAssignable(live("a"), { id: "b", status: "coming_soon" }, 2)).toBe(false);
    expect(checkAssignable(live("a"), live("b"), 0)).toBe(false);
    expect(checkAssignable(live("a"), live("a"), 2)).toBe(false);
  });
});
