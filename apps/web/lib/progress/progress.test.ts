import { describe, expect, it, vi } from "vitest";
import { createGuard } from "../authz/guard";
import { ownProgress, progressGet, progressImport, progressPut } from "./handler";
import { buildImportPayload, filterKnownTopics } from "./import-payload";
import {
  ImportBodySchema,
  ProgressRowSchema,
  ProgressStateSchema,
  SetProgressBodySchema,
  TopicIdParamSchema,
} from "./schemas";

describe("progress schemas", () => {
  it("rejects unknown states", () => {
    expect(ProgressStateSchema.safeParse("seen").success).toBe(false);
    expect(ProgressStateSchema.safeParse("done").success).toBe(true);
  });
  it("strips forged identity keys from the PUT body", () => {
    const r = SetProgressBodySchema.parse({ state: "done", membershipId: "x", tenantId: "y" });
    expect(r).toEqual({ state: "done" });
  });
  it("import: rejects over 500 keys and non-enum values", () => {
    const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`t${i}`, "done"]));
    expect(ImportBodySchema.safeParse({ topics: many }).success).toBe(false);
    expect(ImportBodySchema.safeParse({ topics: { a: "nope" } }).success).toBe(false);
    expect(ImportBodySchema.safeParse({ topics: { a: "opened" } }).success).toBe(true);
  });
  it("row schema carries only topicId, state, updatedAt", () => {
    const r = ProgressRowSchema.parse({ topicId: "a", state: "done", updatedAt: "t", id: "1" });
    expect(Object.keys(r).sort()).toEqual(["state", "topicId", "updatedAt"]);
  });
  it("topic id param rejects path tricks", () => {
    expect(TopicIdParamSchema.safeParse("../x").success).toBe(false);
    expect(TopicIdParamSchema.safeParse("llm-basics").success).toBe(true);
  });
});

describe("import payload", () => {
  it("filterKnownTopics drops unknown ids", () => {
    expect(filterKnownTopics(["a", "b", "c"], new Set(["a", "c"]))).toEqual(["a", "c"]);
    expect(filterKnownTopics([], new Set())).toEqual([]);
  });
  it("buildImportPayload sends ids and states only", () => {
    const p = {
      v: 2,
      firstOpened: { a: true, b: true },
      items: { b: { seenAt: 1700000000000 }, c: { seenAt: 5 }, d: {} },
      answers: { q: "secret" },
      favorites: { concepts: ["a"] },
      last: { trackId: "a" },
    };
    const out = buildImportPayload(p);
    expect(out).toEqual({ topics: { a: "opened", b: "done", c: "done" } });
    expect(JSON.stringify(out)).not.toMatch(/secret|1700000000000|favorites|last/);
  });
});

describe("guarded handlers with the flag off", () => {
  it("return an empty 404 before touching sessions or the DB", async () => {
    const touched = vi.fn();
    const guard = createGuard({
      enabled: () => false,
      sessions: { get: async () => (touched(), null) },
      lookup: async () => (touched(), null),
      run: async () => (touched(), undefined as never),
    });
    const deps = {
      now: () => new Date(),
      knownTopics: async () => (touched(), []),
      limit: async () => (touched(), true),
      report: touched,
    };
    const url = "http://localhost:3000/t/acme/api/progress";
    const params = Promise.resolve({ slug: "acme", topicId: "a" });
    const g = guard.withAuthz("progress.read", ownProgress, async (c) => progressGet(c));
    const p = guard.withAuthz("progress.update", ownProgress, async (c) => progressPut(c, deps));
    const i = guard.withAuthz("progress.update", ownProgress, async (c) => progressImport(c, deps));
    for (const r of [
      await g(new Request(url), { params }),
      await p(new Request(`${url}/a`, { method: "PUT" }), { params }),
      await i(new Request(`${url}/import`, { method: "POST" }), { params }),
    ]) {
      expect(r.status).toBe(404);
      expect(await r.text()).toBe("");
    }
    expect(touched).not.toHaveBeenCalled();
  });
});
