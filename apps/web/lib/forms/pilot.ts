// "Request a pilot" (T-150). One Zod schema, shared by the client form and POST /api/pilot-request.
// Deps are injected so integration tests pin a limiter and a mailer. Order: origin, JSON, honeypot, Zod,
// limiter, send. Never logs, returns or reports the submitted email, company or note.
import { z } from "zod";

export const OTHER_TRANSITION = "other";
export const NOTE_MAX = 500;
/** Honeypot field name: hidden from people, tempting to bots. */
export const HONEYPOT_FIELD = "website";

export type PilotTransitionOption = { value: string; label: string };

/** Select value for a live move: "<from>:<to>" (role ids). */
export const transitionValue = (from: string, to: string) => `${from}:${to}`;

/** `allowed` is the list of valid transition values (curated moves); "other" is always valid. */
export function pilotRequestSchema(allowed: readonly string[]) {
  const ok = new Set([...allowed, OTHER_TRANSITION]);
  return z.object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .pipe(z.email({ error: "Enter a work email address" })),
    company: z
      .string()
      .trim()
      .min(1, "Enter your company name")
      .max(120, "Keep the company name under 120 characters"),
    transition: z.string().refine((v) => ok.has(v), "Pick a move from the list"),
    note: z
      .string()
      .trim()
      .max(NOTE_MAX, `Keep the note under ${NOTE_MAX} characters`)
      .transform((v) => (v === "" ? null : v))
      .nullable()
      .default(null),
  });
}
export type PilotRequestInput = z.infer<ReturnType<typeof pilotRequestSchema>>;

export type PilotDeps = {
  /** Structural subset of the Mailer adapter (`getAdapters().mailer` fits); keeps this module free of adapter code. */
  mailer: { send(m: { to: string[]; subject: string; text: string }): Promise<unknown> };
  /** Inbox that receives requests; set by the human. Unset means unavailable (503). */
  inbox: string | undefined;
  allowedTransitions: () => Promise<readonly string[]>;
  /** Resolves true when allowed. */
  limiter: (key: string) => boolean | Promise<boolean>;
  clientIp: (h: Headers) => string;
  /** Error class name and stage only. */
  report: (stage: "parse" | "limit" | "send", errorClass: string) => void;
  windowMs: number;
};

const MAX_BODY_BYTES = 4096;
const json = (status: number, body: Record<string, unknown>, headers?: Record<string, string>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = (
    req.headers.get("x-forwarded-host") ??
    req.headers.get("host") ??
    new URL(req.url).host
  )
    .split(",")[0]!
    .trim();
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

const errorClass = (e: unknown): string => (e instanceof Error ? e.name : "UnknownError");

export async function handlePilotRequest(req: Request, deps: PilotDeps): Promise<Response> {
  if (!sameOrigin(req)) return json(403, { error: "forbidden" });

  let raw: Record<string, unknown>;
  try {
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
      return json(400, { error: "invalid" });
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return json(400, { error: "invalid" });
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return json(400, { error: "invalid" });
    raw = parsed as Record<string, unknown>;
  } catch (e) {
    deps.report("parse", errorClass(e));
    return json(400, { error: "invalid" });
  }

  // Honeypot: look successful, store and send nothing, burn no limiter slot.
  const trap = raw[HONEYPOT_FIELD];
  if (typeof trap === "string" ? trap.trim() !== "" : trap != null) return json(200, { ok: true });

  const parsed = pilotRequestSchema(await deps.allowedTransitions()).safeParse(raw);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of parsed.error.issues) fieldErrors[String(i.path[0] ?? "form")] ??= i.message;
    return json(400, { error: "invalid", fieldErrors });
  }

  if (!(await deps.limiter(`pilot-request:${deps.clientIp(req.headers)}`))) {
    const retry = Math.max(1, Math.ceil((deps.windowMs - (Date.now() % deps.windowMs)) / 1000));
    return json(429, { error: "rate_limited" }, { "retry-after": String(retry) });
  }

  if (!deps.inbox) return json(503, { error: "unavailable" });
  const r = parsed.data;
  try {
    await deps.mailer.send({
      to: [deps.inbox],
      // Header values must be one line; the submitted fields stay in the body only.
      subject: "New pilot request",
      text: [
        `Work email: ${r.email}`,
        `Company: ${r.company}`,
        `Move: ${r.transition}`,
        `Note: ${r.note ?? "(none)"}`,
      ].join("\n"),
    });
    return json(200, { ok: true });
  } catch (e) {
    deps.report("send", errorClass(e));
    return json(503, { error: "unavailable" });
  }
}
