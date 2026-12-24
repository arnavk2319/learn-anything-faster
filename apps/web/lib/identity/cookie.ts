// The only place that touches cookie syntax (T-133 design s6). One cookie per tenant slug, because path tenancy
// puts every tenant on one host and `__Host-` forces Path=/.

/** Production can never take the dev branch: it needs NODE_ENV to be something other than "production". */
export const isDevCookieMode = (env: Record<string, string | undefined> = process.env): boolean =>
  env.NODE_ENV !== "production";

export function cookieName(slug: string, dev: boolean = isDevCookieMode()): string {
  return dev ? `laf-${slug}` : `__Host-laf-${slug}`;
}

function attrs(dev: boolean, maxAgeSeconds: number): string {
  return `${dev ? "" : "Secure; "}HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

export function serializeSessionCookie(
  slug: string,
  token: string,
  expiresAt: Date,
  opts: { dev?: boolean; now?: Date } = {},
): string {
  const dev = opts.dev ?? isDevCookieMode();
  const now = opts.now ?? new Date();
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  return `${cookieName(slug, dev)}=${token}; ${attrs(dev, maxAge)}`;
}

export function clearSessionCookie(slug: string, opts: { dev?: boolean } = {}): string {
  const dev = opts.dev ?? isDevCookieMode();
  return `${cookieName(slug, dev)}=; ${attrs(dev, 0)}`;
}

/** Value of one named cookie from a Cookie header, or null. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || null;
  }
  return null;
}
