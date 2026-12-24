import { describe, expect, it } from "vitest";
import { buildSignInMail, cleanLine } from "./mail";

describe("sign-in mail", () => {
  it("builds the link from the given origin with the token in the fragment", () => {
    const m = buildSignInMail({
      orgName: "Acme",
      slug: "acme",
      token: "T".repeat(43),
      origin: "https://app.example.test/",
    });
    expect(m.text).toContain(`https://app.example.test/t/acme/login/verify#t=${"T".repeat(43)}`);
    expect(m.subject).toBe("Your sign-in link for Acme");
    expect(m.text).toContain("works once and expires in 15 minutes");
  });
  it("strips line breaks and control characters from the company name", () => {
    expect(cleanLine("Ac\r\nme\u0000 Inc")).toBe("Ac me Inc");
    const m = buildSignInMail({
      orgName: "A\r\nBcc: x",
      slug: "a1",
      token: "t",
      origin: "http://localhost:3000",
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
  });
});
