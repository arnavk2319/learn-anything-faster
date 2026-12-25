// Invitation mail text (T-134 design s4.3). Company name, the link and the expiry only: no inviter, no role.
import { INVITE_TTL_DAYS } from "./invite-config";
import { cleanLine } from "./mail";

export function buildInviteMail(input: {
  orgName: string;
  slug: string;
  token: string;
  origin: string;
}): { subject: string; text: string } {
  const org = cleanLine(input.orgName) || "your company";
  const base = input.origin.replace(/\/+$/, "");
  const link = `${base}/t/${input.slug}/invite#t=${input.token}`;
  return {
    subject: cleanLine(`You are invited to join ${org}`, 200),
    text: [
      org,
      "",
      `Accept the invitation: ${link}`,
      "",
      `This link works once and expires in ${INVITE_TTL_DAYS} days. If you were not expecting this, ignore this email.`,
    ].join("\n"),
  };
}
