import { describe, expect, it } from "vitest";
import { takeFragmentToken } from "./confirm-token";

const VALID = "a".repeat(43);
function fakeWin(hash: string) {
  const win = {
    location: { hash, pathname: "/t/alpha/login/verify" },
    history: {
      replaceState: (_d: null, _u: string, url: string) => {
        calls.push(url);
        win.location.hash = ""; // like a real browser: the fragment is gone after replaceState
      },
    },
  };
  const calls: string[] = [];
  return { win, calls };
}

describe("takeFragmentToken (strict-mode double effect)", () => {
  it("returns the token on both runs even though the first run strips the hash", () => {
    const { win, calls } = fakeWin(`#t=${VALID}`);
    const ref = { current: null as string | null };
    expect(takeFragmentToken(ref, win)).toBe(VALID);
    expect(win.location.hash).toBe("");
    expect(takeFragmentToken(ref, win)).toBe(VALID);
    expect(calls).toEqual(["/t/alpha/login/verify"]);
  });

  it("returns empty for a missing or malformed token, on both runs", () => {
    for (const hash of ["", "#t=short", `#x=${VALID}`]) {
      const { win } = fakeWin(hash);
      const ref = { current: null as string | null };
      expect(takeFragmentToken(ref, win)).toBe("");
      expect(takeFragmentToken(ref, win)).toBe("");
    }
  });
});
