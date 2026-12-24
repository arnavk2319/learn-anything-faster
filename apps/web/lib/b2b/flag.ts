// Server-side B2B feature flag (plan section 12). Off unless B2B_ENABLED is "true" or "1".
// Read at request time on the server only; never exposed to the client bundle.
export function b2bEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = env.B2B_ENABLED?.trim().toLowerCase();
  return v === "true" || v === "1";
}
