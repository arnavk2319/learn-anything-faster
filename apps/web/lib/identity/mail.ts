// Sign-in mail text (T-133 design s4.2). The Mailer contract has no template field, so the text is built here.
// Nothing but the company name and the link: no user name, no role.
import { LINK_TTL_MS } from "./lifetimes";

/** CR, LF and other control characters become spaces (header injection); length capped. */
export function cleanLine(s: string, max = 120): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    out += c < 0x20 || c === 0x7f ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, max);
}

export function buildSignInMail(input: {
  orgName: string;
  slug: string;
  token: string;
  origin: string;
}): { subject: string; text: string } {
  const org = cleanLine(input.orgName) || "your company";
  const base = input.origin.replace(/\/+$/, "");
  const link = `${base}/t/${input.slug}/login/verify#t=${input.token}`;
  return {
    subject: `Your sign-in link for ${org}`,
    text: [
      org,
      "",
      `Sign in: ${link}`,
      "",
      `This link works once and expires in ${Math.round(LINK_TTL_MS / 60_000)} minutes. If you did not ask for it, ignore this email.`,
    ].join("\n"),
  };
}
