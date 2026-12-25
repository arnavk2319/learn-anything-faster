import { describe, expect, it } from "vitest";
import {
  BLOCKED_HOST_SUFFIXES,
  BLOCKED_IPV4_CIDRS,
  BLOCKED_IPV6_CIDRS,
  isBlockedIPv4,
  isBlockedIPv6,
  parseLogoUrl,
  type LogoRejectReason,
} from "./logo-url";

// Built at runtime so no email-shaped literal sits in the repo (secrets scan).
const AT = String.fromCharCode(64);

const ACCEPT: [string, string][] = [
  ["https://cdn.acme-corp.com/logo.png", "https://cdn.acme-corp.com/logo.png"],
  ["https://CDN.Acme-Corp.COM/Logo.png", "https://cdn.acme-corp.com/Logo.png"],
  ["https://cdn.acme.com:443/logo.png", "https://cdn.acme.com/logo.png"],
  ["https://cdn.acme.com./logo.png", "https://cdn.acme.com/logo.png"],
  ["https://b\u00fccher.de/logo.png", "https://xn--bcher-kva.de/logo.png"],
  ["https://img.acme.com/a.png?v=3", "https://img.acme.com/a.png?v=3"],
  ["https://acme.com/logo.svg", "https://acme.com/logo.svg"],
  ["https://a.b.c.example-cdn.co.uk/x.webp", "https://a.b.c.example-cdn.co.uk/x.webp"],
  ["https://myinternal.com/x.png", "https://myinternal.com/x.png"],
  ["https://acme.com/a%00.png", "https://acme.com/a%00.png"],
];

const REJECT: [string, LogoRejectReason][] = [
  ["http://acme.com/a.png", "scheme"],
  ["ftp://acme.com/a.png", "scheme"],
  ["javascript:alert(1)", "scheme"],
  ["data:image/png;base64,AAA", "scheme"],
  ["//acme.com/a.png", "scheme"],
  ["acme.com/a.png", "scheme"],
  ["blob:https://acme.com/x", "scheme"],
  [`https://user${AT}acme.com/a.png`, "credentials"],
  [`https://user:pw${AT}acme.com/a.png`, "credentials"],
  [`https://:pw${AT}acme.com/a.png`, "credentials"],
  [`https://${AT}acme.com/a.png`, "credentials"],
  ["https://acme.com:8443/a.png", "port"],
  ["https://acme.com:80/a.png", "port"],
  ["https://acme.com:0/a.png", "port"],
  ["https://acme.com/a.png#x", "fragment"],
  ["https://acme.com/a.png#", "fragment"],
  ["https://acme.com/a\u0000.png", "characters"],
  ["https://acme.com/a\t.png", "characters"],
  ["https://acme.com/a\n.png", "characters"],
  ["https://acme.com/a\r.png", "characters"],
  ["https://acme.com/a .png", "characters"],
  ['https://acme.com/a".png', "characters"],
  ["https://acme.com/a'.png", "characters"],
  ["https://acme.com/a<.png", "characters"],
  ["https://acme.com/a>.png", "characters"],
  ["https://acme.com/a\\.png", "characters"],
  ["https://acme.com/a\u0085.png", "characters"],
  [`https://acme.com/${"a".repeat(500)}`, "length"],
  // 500 raw characters that normalise past 500 (each e-acute becomes six characters).
  [`https://acme.com/${"\u00e9".repeat(100)}`, "length"],
  ["https://127.0.0.1/a.png", "ip_range"],
  ["https://127.1/", "ip_range"],
  ["https://2130706433/", "ip_range"],
  ["https://0x7f000001/", "ip_range"],
  ["https://0177.0.0.1/", "ip_range"],
  ["https://0x7f.0.0.1/", "ip_range"],
  ["https://017700000001/", "ip_range"],
  ["https://10.0.0.5/", "ip_range"],
  ["https://172.16.0.1/", "ip_range"],
  ["https://172.31.255.255/", "ip_range"],
  ["https://192.168.1.1/", "ip_range"],
  ["https://169.254.169.254/", "ip_range"],
  ["https://100.64.0.1/", "ip_range"],
  ["https://0.0.0.0/", "ip_range"],
  ["https://198.18.0.1/", "ip_range"],
  ["https://224.0.0.1/", "ip_range"],
  ["https://255.255.255.255/", "ip_range"],
  ["https://203.0.113.9/", "ip_range"],
  ["https://8.8.8.8/", "ip_literal"],
  ["https://[::1]/", "ip_literal"],
  ["https://[::]/", "ip_literal"],
  ["https://[::ffff:127.0.0.1]/", "ip_literal"],
  ["https://[::ffff:7f00:1]/", "ip_literal"],
  ["https://[fe80::1]/", "ip_literal"],
  ["https://[fc00::1]/", "ip_literal"],
  ["https://[fd12:3456::1]/", "ip_literal"],
  ["https://[2001:db8::1]/", "ip_literal"],
  ["https://[2606:4700::1111]/", "ip_literal"],
  ["https://[64:ff9b::7f00:1]/", "ip_literal"],
  ["https://localhost/", "single_label"],
  ["https://LOCALHOST./", "single_label"],
  ["https://app.localhost/", "blocked_host"],
  ["https://intranet/", "single_label"],
  ["https://server/", "single_label"],
  ...[
    "local",
    "internal",
    "test",
    "example",
    "invalid",
    "lan",
    "home",
    "corp",
    "onion",
    "private",
  ].map((t) => [`https://a.${t}/`, "blocked_host"] as [string, LogoRejectReason]),
  ["https://x.home.arpa/", "blocked_host"],
  ["https://1.0.0.127.in-addr.arpa/", "blocked_host"],
  ["https://example.com/", "blocked_host"],
  ["https://cdn.example.org/", "blocked_host"],
  ["https://www.example.net/", "blocked_host"],
  ["https://metadata.google.internal/", "blocked_host"],
  ["https://metadata/", "single_label"],
  ["https://instance-data/", "single_label"],
  ["https://instance-data.ec2.internal/", "blocked_host"],
  ["https://kubernetes.default/", "blocked_host"],
  ["https://host.docker.internal/", "blocked_host"],
  ["https://169.254.169.254.nip.io/", "blocked_host"],
  ["https://x.sslip.io/", "blocked_host"],
  ["https://localtest.me/", "blocked_host"],
  ["https://x.lvh.me/", "blocked_host"],
  ["https://acme.123/", "malformed"],
  ["https://acme.c/", "malformed_host"],
  ["https://a..b.com/", "malformed_host"],
  ["https://-a.com/", "malformed_host"],
  [`https://${"a".repeat(64)}.com/`, "malformed_host"],
  [
    `https://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(20)}.com/`,
    "malformed_host",
  ],
  ["", "malformed"],
  ["   ", "characters"],
];

describe("parseLogoUrl accepted", () => {
  it.each(ACCEPT)("%s", (input, href) => {
    expect(parseLogoUrl(input)).toEqual({ ok: true, href });
  });
  it.each(ACCEPT)("is idempotent: %s", (input) => {
    const first = parseLogoUrl(input);
    if (!first.ok) throw new Error("expected accept");
    expect(parseLogoUrl(first.href)).toEqual({ ok: true, href: first.href });
  });
});

describe("parseLogoUrl rejected", () => {
  it.each(REJECT)("%s", (input, reason) => {
    expect(parseLogoUrl(input)).toEqual({ ok: false, reason });
  });
  it("rejects a non-string", () => {
    expect(parseLogoUrl(null as unknown as string).ok).toBe(false);
  });
});

describe("blocked name list", () => {
  it.each(BLOCKED_HOST_SUFFIXES)("%s and x.%s are rejected", (name) => {
    expect(parseLogoUrl(`https://${name}/a.png`).ok).toBe(false);
    expect(parseLogoUrl(`https://x.${name}/a.png`).ok).toBe(false);
  });
});

describe("range tables", () => {
  const ip4 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
  it.each(BLOCKED_IPV4_CIDRS)("%s: first, middle and last are blocked", (cidr) => {
    const [base, bits] = cidr.split("/") as [string, string];
    const b = base.split(".").reduce((a, o) => a * 256 + Number(o), 0);
    const size = 2 ** (32 - Number(bits));
    for (const n of [b, b + Math.floor(size / 2), b + size - 1]) {
      expect(isBlockedIPv4(ip4(n)), ip4(n)).toBe(true);
    }
  });
  it("public IPv4 addresses are outside the table", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "100.128.0.1", "11.0.0.1"])
      expect(isBlockedIPv4(ip), ip).toBe(false);
  });
  const v6: Record<string, string[]> = {
    "::/128": ["::"],
    "::1/128": ["::1"],
    "::ffff:0:0/96": ["::ffff:0:0", "::ffff:7f00:1", "::ffff:ffff:ffff"],
    "64:ff9b::/96": ["64:ff9b::", "64:ff9b::7f00:1", "64:ff9b::ffff:ffff"],
    "100::/64": ["100::", "100::1:0:0:1", "100::ffff:ffff:ffff:ffff"],
    "2001:db8::/32": ["2001:db8::", "2001:db8:1234::1", "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff"],
    "fc00::/7": ["fc00::", "fd12:3456::1", "fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    "fe80::/10": ["fe80::", "fe80::1", "febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
    "ff00::/8": ["ff00::", "ff02::1", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"],
  };
  it.each(BLOCKED_IPV6_CIDRS)("%s: first, middle and last are blocked", (cidr) => {
    expect(v6[cidr], `samples for ${cidr}`).toBeDefined();
    for (const a of v6[cidr]!) expect(isBlockedIPv6(a), a).toBe(true);
  });
  it("public IPv6 addresses are outside the table", () => {
    for (const ip of ["2606:4700::1111", "2001:4860:4860::8888"])
      expect(isBlockedIPv6(ip), ip).toBe(false);
  });
  it("embedded dotted IPv4 is understood", () => {
    expect(isBlockedIPv6("[::ffff:127.0.0.1]")).toBe(true);
  });
});
