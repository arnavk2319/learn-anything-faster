import { describe, expect, it } from "vitest";
import { accentContrast, formatContrast, hasAccentContrast } from "./contrast";

describe("accentContrast", () => {
  it("black on white is 21 and white on white is 1", () => {
    expect(accentContrast("#000000")).toBeCloseTo(21, 5);
    expect(accentContrast("#ffffff")).toBeCloseTo(1, 5);
  });
  it("both sides of the 4.5 boundary", () => {
    expect(hasAccentContrast("#767676")).toBe(true); // 4.54
    expect(hasAccentContrast("#777777")).toBe(false); // 4.48
  });
  it("formats floored so a failing value never shows as 4.50", () => {
    expect(formatContrast(4.499)).toBe("4.49");
    expect(formatContrast(21)).toBe("21.00");
  });
  it("invalid input counts as 1", () => {
    expect(accentContrast("red")).toBe(1);
  });
});
