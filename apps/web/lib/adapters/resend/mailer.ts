// Resend Mailer (T-160): one fetch over HTTPS to the fixed Resend URL, Bearer key from env. No SDK, no retries
// (sign-in links are single use; the caller decides). Errors and logs never carry the key, recipients or body.
import { MailMessageSchema, type MailMessage, type Mailer } from "../types";

export const RESEND_URL = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;
const noLineBreaks = (s: string) => !/[\r\n\0]/.test(s);

export class MailDeliveryError extends Error {
  status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "MailDeliveryError";
    this.status = status;
  }
}

export interface ResendConfig {
  apiKey: string;
  from: string;
  replyTo?: string;
}

/** Reads and checks the env. Messages name variables only, never values. */
export function resendConfigFromEnv(env: Record<string, string | undefined>): ResendConfig {
  const apiKey = env.RESEND_API_KEY?.trim();
  const from = env.MAIL_FROM?.trim();
  const replyTo = env.MAIL_REPLY_TO?.trim() || undefined;
  if (!apiKey) throw new Error("MAILER_ADAPTER=resend requires RESEND_API_KEY");
  if (!from) throw new Error("MAILER_ADAPTER=resend requires MAIL_FROM");
  if (!noLineBreaks(apiKey)) throw new Error("RESEND_API_KEY is malformed");
  if (!noLineBreaks(from)) throw new Error("MAIL_FROM is malformed");
  if (replyTo && !noLineBreaks(replyTo)) throw new Error("MAIL_REPLY_TO is malformed");
  return { apiKey, from, replyTo };
}

type Log = (line: string) => void;

export class ResendMailer implements Mailer {
  private cfg: ResendConfig;
  // Only status codes and ids go through this; default is the server console.
  private log: Log;
  constructor(cfg: ResendConfig, log: Log = (l) => console.warn(l)) {
    this.cfg = cfg;
    this.log = log;
  }

  async send(input: MailMessage): Promise<{ id: string }> {
    const msg = MailMessageSchema.parse(input);
    let res: Response;
    try {
      res = await fetch(RESEND_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: this.cfg.from,
          to: msg.to,
          subject: msg.subject,
          text: msg.text,
          ...(this.cfg.replyTo ? { reply_to: this.cfg.replyTo } : {}),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      this.log(`resend: ${timedOut ? "timeout" : "network error"}`);
      throw new MailDeliveryError(
        timedOut ? "resend: request timed out" : "resend: request failed",
      );
    }
    if (!res.ok) {
      this.log(`resend: status ${res.status}`);
      throw new MailDeliveryError(`resend: delivery rejected (status ${res.status})`, res.status);
    }
    let id: unknown;
    try {
      id = ((await res.json()) as { id?: unknown }).id;
    } catch {
      id = undefined;
    }
    if (typeof id !== "string" || !id) {
      this.log(`resend: status ${res.status} without id`);
      throw new MailDeliveryError("resend: response had no message id", res.status);
    }
    return { id };
  }
}
