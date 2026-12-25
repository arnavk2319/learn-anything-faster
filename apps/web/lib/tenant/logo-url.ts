// The one and only validator for a tenant logo URL (T-152 design 3.1). Pure: standard library and `URL` only.
// Called at write time (PUT branding, via Zod) and again at render time before an <img> is emitted, so the rules
// are retroactive: tightening them needs no data migration. The normalised `href` is what gets stored and shown.
//
// What it proves: a canonical https URL on a public-looking registrable-style name, with no credentials, port,
// fragment or smuggled characters, that does not name an IP (any spelling), loopback, private, link-local, CGNAT,
// reserved or special-use host. That stops an admin choosing a logo address that points every visitor's browser at
// an internal or metadata endpoint.
// What it does not prove: that a public name resolves to a public address (DNS can point a name at a private IP),
// that the image is benign, or that the host will not track viewers. That is why the server NEVER fetches the logo
// (no validation request, proxy or next/image); only the viewer's browser loads it, under the CSP, without credentials.
// Accepted residual: a viewer inside a private network could send a blind image GET to an internal address.

export type LogoRejectReason =
  | "malformed"
  | "length"
  | "characters"
  | "scheme"
  | "credentials"
  | "port"
  | "fragment"
  | "ip_literal"
  | "ip_range"
  | "single_label"
  | "blocked_host"
  | "malformed_host";

export type LogoParse = { ok: true; href: string } | { ok: false; reason: LogoRejectReason };

export const MAX_LOGO_URL_LENGTH = 500;

/**
 * Whole-label suffix match: `a.b.internal` and `internal` match `internal`, `myinternal.com` does not.
 * Special-use TLDs, reserved example domains, cloud-metadata names and public names that embed or resolve to an IP.
 */
export const BLOCKED_HOST_SUFFIXES: readonly string[] = [
  "local",
  "localhost",
  "internal",
  "test",
  "example",
  "invalid",
  "lan",
  "home",
  "corp",
  "intranet",
  "private",
  "onion",
  "arpa",
  "example.com",
  "example.net",
  "example.org",
  "metadata.google.internal",
  "metadata",
  "instance-data",
  "instance-data.ec2.internal",
  "kubernetes.default",
  "host.docker.internal",
  "gateway.docker.internal",
  "host.containers.internal",
  "nip.io",
  "sslip.io",
  "xip.io",
  "localtest.me",
  "lvh.me",
];

/** IPv4 ranges rejected as a second layer. Every IP literal is already rejected before this table is consulted. */
export const BLOCKED_IPV4_CIDRS: readonly string[] = [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "255.255.255.255/32",
];

export const BLOCKED_IPV6_CIDRS: readonly string[] = [
  "::/128",
  "::1/128",
  "::ffff:0:0/96",
  "64:ff9b::/96",
  "100::/64",
  "2001:db8::/32",
  "fc00::/7",
  "fe80::/10",
  "ff00::/8",
];

function parseIPv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  let n = 0;
  for (let i = 1; i <= 4; i++) {
    const o = Number(m[i]);
    if (o > 255) return null;
    n = n * 256 + o;
  }
  return n;
}

/** Full IPv6 text to a 128-bit integer. Accepts `::` compression and a trailing dotted IPv4. Null if invalid. */
function parseIPv6(input: string): bigint | null {
  let s = input.replace(/^\[|\]$/g, "");
  if (!/^[0-9a-f:.]+$/i.test(s)) return null;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const v4 = parseIPv4(tail[1]!);
    if (v4 === null) return null;
    s = `${s.slice(0, s.length - tail[1]!.length)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (h: string): string[] | null => (h === "" ? [] : h.split(":"));
  const head = toGroups(halves[0]!)!;
  const rest = halves.length === 2 ? toGroups(halves[1]!)! : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill("0"), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

function inCidr4(ip: number, cidr: string): boolean {
  const [base, bits] = cidr.split("/") as [string, string];
  const b = parseIPv4(base)!;
  const len = Number(bits);
  if (len === 0) return true;
  const mask = len === 32 ? 0xffffffff : (0xffffffff << (32 - len)) >>> 0;
  return (ip & mask) >>> 0 === (b & mask) >>> 0;
}

/** True when the dotted IPv4 text lies in any blocked range. Unparseable input counts as blocked. */
export function isBlockedIPv4(host: string): boolean {
  const ip = parseIPv4(host);
  return ip === null || BLOCKED_IPV4_CIDRS.some((c) => inCidr4(ip, c));
}

/** True when the IPv6 text (with or without brackets) lies in any blocked range. Unparseable counts as blocked. */
export function isBlockedIPv6(host: string): boolean {
  const ip = parseIPv6(host);
  if (ip === null) return true;
  return BLOCKED_IPV6_CIDRS.some((c) => {
    const [base, bits] = c.split("/") as [string, string];
    const shift = BigInt(128 - Number(bits));
    return ip >> shift === parseIPv6(base)! >> shift;
  });
}

// eslint-disable-next-line no-control-regex -- rejecting control characters is the point
const FORBIDDEN_RAW = /[\u0000-\u0020\u007f-\u009f"'`<>\\]/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const TLD = /^(?:xn--[a-z0-9-]{1,59}|[a-z]{2,24})$/;

function blockedName(host: string): boolean {
  return BLOCKED_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

export function parseLogoUrl(input: string): LogoParse {
  const fail = (reason: LogoRejectReason): LogoParse => ({ ok: false, reason });
  if (typeof input !== "string" || input.length === 0) return fail("malformed");
  if (input.length > MAX_LOGO_URL_LENGTH) return fail("length");
  if (FORBIDDEN_RAW.test(input)) return fail("characters");
  if (!/^https:\/\//i.test(input)) return fail("scheme");
  const authority = /^https:\/\/([^/?#]*)/i.exec(input)![1]!;
  if (authority.includes("@")) return fail("credentials");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return fail("malformed");
  }
  if (url.protocol !== "https:") return fail("scheme");
  if (url.username !== "" || url.password !== "") return fail("credentials");
  if (url.port !== "") return fail("port");
  if (input.includes("#") || url.hash !== "") return fail("fragment");

  let host = url.hostname.toLowerCase();
  if (host.startsWith("[")) return fail("ip_literal");
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host === "" || host.length > 253) return fail("malformed_host");
  const labels = host.split(".");
  if (labels.some((l) => l.length === 0 || l.length > 63)) return fail("malformed_host");

  // WHATWG already canonicalises every IPv4 spelling (decimal, hex, octal, short) to dotted decimal.
  if (/^\d+(?:\.\d+){0,3}$/.test(host) || /^(?:\d+|0x[0-9a-f]*)$/.test(labels[labels.length - 1]!))
    return fail(isBlockedIPv4(host) ? "ip_range" : "ip_literal");
  if (labels.length < 2) return fail("single_label");
  if (blockedName(host)) return fail("blocked_host");
  if (!labels.every((l) => LABEL.test(l)) || !TLD.test(labels[labels.length - 1]!))
    return fail("malformed_host");

  if (host !== url.hostname.toLowerCase()) url.hostname = host;
  const href = url.href;
  if (href.length > MAX_LOGO_URL_LENGTH) return fail("length");
  if (!/^https:\/\/[\x21-\x7e]+$/.test(href) || /["'`<>\\]/.test(href)) return fail("characters");
  return { ok: true, href };
}
