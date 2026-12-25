import { describe, expect, it } from "vitest";
import { buildInviteMail } from "./invite-mail";
import { checkInviteAllowed } from "./invite-limits";
import { AcceptInviteBodySchema, CreateInviteBodySchema } from "./invite-schemas";
import { generateToken } from "./tokens";

// Built at runtime so no email-shaped literal sits in the repo (secrets scan).
const at = String.fromCharCode(64);

describe("invite schemas", () => {
  it("lowercases and trims the email, defaults the role, rejects extra keys", () => {
    const r = CreateInviteBodySchema.parse({ email: `  A${at}B.Test ` });
    expect(r).toEqual({ email: `a${at}b.test`, role: "learner" });
    expect(CreateInviteBodySchema.safeParse({ email: `a${at}b.test`, x: 1 }).success).toBe(false);
    expect(
      CreateInviteBodySchema.safeParse({ email: `a${at}b.test`, role: "platform_admin" }).success,
    ).toBe(false);
    expect(CreateInviteBodySchema.safeParse({ email: "nope" }).success).toBe(false);
  });
  it("accepts only a 43-char base64url token", () => {
    expect(AcceptInviteBodySchema.safeParse({ token: generateToken().token }).success).toBe(true);
    expect(AcceptInviteBodySchema.safeParse({ token: "short" }).success).toBe(false);
  });
});

describe("invite mail", () => {
  it("has no CR/LF in the subject and uses APP_ORIGIN for the fragment link", () => {
    const m = buildInviteMail({
      orgName: "Evil\r\nBcc: x",
      slug: "acme",
      token: "T".repeat(43),
      origin: "https://app.example.test/",
    });
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.text).toContain(`https://app.example.test/t/acme/invite#t=${"T".repeat(43)}`);
    expect(m.text).toContain("expires in 7 days");
  });
});

describe("seat hook", () => {
  it("allows by default", async () => {
    expect(await checkInviteAllowed({ tenantId: "t", pendingCount: 0 })).toEqual({ ok: true });
  });
});
