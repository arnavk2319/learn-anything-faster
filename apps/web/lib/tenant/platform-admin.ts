// Platform admin identity proof (T-138 design s11, option A): PLATFORM_ADMIN_EMAIL plus an emailed one-time code held
// only in memory. No table, no migration. Every collaborator is injected. The code is never printed or logged.
import { randomInt } from "node:crypto";

export const CODE_ATTEMPTS = 3;
export const CODE_LIFE_MS = 10 * 60 * 1000;

export type ProofDeps = {
  env: string | undefined; // PLATFORM_ADMIN_EMAIL value
  isTTY: boolean;
  now(): Date;
  random(): number; // 0..999999
  mailer: { send(m: { to: string[]; subject: string; text: string }): Promise<unknown> };
  /** Reads one line from the operator; null at end of input. */
  readLine(prompt: string): Promise<string | null>;
};

export type ProofResult =
  | { ok: true; email: string }
  | {
      ok: false;
      reason: "no_email" | "bad_email" | "no_tty" | "mail_failed" | "wrong_code" | "expired";
    };

export const defaultRandom = (): number => randomInt(0, 1_000_000);

export function parsePlatformEmail(v: string | undefined): string | null {
  const e = (v ?? "").trim().toLowerCase();
  return e.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(e) ? e : null;
}

export async function proveIdentity(d: ProofDeps): Promise<ProofResult> {
  if (!d.env || d.env.trim() === "") return { ok: false, reason: "no_email" };
  const email = parsePlatformEmail(d.env);
  if (!email) return { ok: false, reason: "bad_email" };
  if (!d.isTTY) return { ok: false, reason: "no_tty" };
  const code = String(d.random()).padStart(6, "0");
  const issued = d.now().getTime();
  try {
    await d.mailer.send({
      to: [email],
      subject: "Platform admin confirmation code",
      text: `Your one-time code is ${code}. It expires in 10 minutes. If you did not run a tenant command, ignore this.`,
    });
  } catch {
    return { ok: false, reason: "mail_failed" };
  }
  for (let i = 0; i < CODE_ATTEMPTS; i++) {
    const line = await d.readLine("Enter the 6-digit code emailed to the platform admin address: ");
    if (d.now().getTime() - issued > CODE_LIFE_MS) return { ok: false, reason: "expired" };
    if (line !== null && line.trim() === code) return { ok: true, email };
  }
  return { ok: false, reason: "wrong_code" };
}
