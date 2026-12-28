// T-152 standing invariant: the server never fetches a tenant logo URL. Fails the build if any file that handles
// the URL can make a network call or use the image optimiser.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import config from "../../next.config";

const WEB = join(__dirname, "../..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f) ? [p] : [];
  });

const SCANNED = [
  ...files(join(WEB, "lib/tenant")),
  ...files(join(WEB, "components/tenant")),
  ...files(join(WEB, "app/t/[slug]/api/branding")),
];

const BANNED: [string, RegExp][] = [
  ["node:http", /["']node:https?["']|from\s+["']https?["']/],
  ["node:net", /["'](?:node:)?net["']/],
  ["node:dns", /["'](?:node:)?dns(?:\/promises)?["']/],
  ["undici", /["']undici["']/],
  ["node-fetch", /["']node-fetch["']/],
  ["axios", /["']axios["']/],
  ["got", /["']got["']/],
  ["ky", /["']ky["']/],
  ["next/image", /["']next\/image["']/],
  ["fetch(", /(?<![\w.])fetch\s*\(/],
];

describe("no server-side fetch of logo URLs", () => {
  it("scans real files", () => {
    expect(SCANNED.length).toBeGreaterThan(8);
  });
  it.each(SCANNED.map((f) => [f.slice(WEB.length + 1), f]))("%s", (_name, file) => {
    const text = readFileSync(file!, "utf8");
    for (const [label, re] of BANNED) expect(re.test(text), `${label} in ${_name}`).toBe(false);
  });
  it("next.config image remotePatterns and domains stay empty", () => {
    const images = (config as { images?: { remotePatterns?: unknown[]; domains?: unknown[] } })
      .images;
    expect(images?.remotePatterns ?? []).toEqual([]);
    expect(images?.domains ?? []).toEqual([]);
  });
});
