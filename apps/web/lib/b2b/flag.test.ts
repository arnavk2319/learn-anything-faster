import { describe, expect, it } from "vitest";
import { b2bEnabled } from "./flag";

describe("b2bEnabled", () => {
  it("is off when unset or anything but true/1", () => {
    expect(b2bEnabled({})).toBe(false);
    expect(b2bEnabled({ B2B_ENABLED: "false" })).toBe(false);
    expect(b2bEnabled({ B2B_ENABLED: "yes" })).toBe(false);
  });
  it("is on for true or 1", () => {
    expect(b2bEnabled({ B2B_ENABLED: "true" })).toBe(true);
    expect(b2bEnabled({ B2B_ENABLED: "1" })).toBe(true);
  });
});
