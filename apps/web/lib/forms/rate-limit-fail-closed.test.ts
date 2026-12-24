import { describe, expect, it, vi } from "vitest";
import { createDbLimiter } from "./rate-limit-db";

describe("createDbLimiter store errors", () => {
  const broken = {
    execute: async () => {
      throw new Error("db down");
    },
  };
  it("fails open by default (forms)", async () => {
    expect(await createDbLimiter(broken, 5, 60_000)("k")).toBe(true);
  });
  it("fails closed with failClosed (auth routes) and still reports", async () => {
    const onError = vi.fn();
    expect(await createDbLimiter(broken, 5, 60_000, { failClosed: true, onError })("k")).toBe(
      false,
    );
    expect(onError).toHaveBeenCalledOnce();
  });
});
