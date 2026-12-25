// Small response helpers shared by the T-152 routes. Every response is no-store; bodies carry codes only.
export const NO_STORE = { "cache-control": "no-store" };
export const json = (status: number, body: unknown, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...extra } });
export const empty = (status: number) => new Response(null, { status, headers: NO_STORE });
export const tooMany = (windowSeconds: number) =>
  json(429, { error: "rate_limited" }, { "retry-after": String(windowSeconds) });

export const MAX_BODY_BYTES = 2048;

/** JSON only (415 otherwise), at most 2 KB. A parse failure or oversize body is a 400 invalid_body. */
export async function readJsonBody(
  req: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return { ok: false, res: empty(415) };
  try {
    const text = await req.text();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES)
      return { ok: false, res: json(400, { error: "invalid_body" }) };
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, res: json(400, { error: "invalid_body" }) };
  }
}
