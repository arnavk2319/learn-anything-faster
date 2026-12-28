// ADR-0036 rule: app code imports only the adapter interfaces (`@/lib/adapters`, the folder index), never an
// adapter module or an SMTP, S3 or OIDC SDK. Only files inside apps/web/lib/adapters/ may.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const ADAPTER_DIR = "apps/web/lib/adapters";
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  ".git",
  "worktrees",
  "test-results",
  "playwright-report",
]);
const SKIP_PREFIX = ["tests/fixtures/adapter-boundary"];
// Vendor SDKs for the four edges. Extend when a vendor is approved (ADR-0036 vendor log).
const SDK =
  /^(nodemailer|@aws-sdk\/|aws-sdk$|aws4|minio$|@smithy\/|openid-client|oauth4webapi|jose$|@workos-inc\/|auth0|@auth0\/|resend$|postmark|@sendgrid\/|imapflow|smtp-)/;

export function findViolations(file: string, src: string): string[] {
  const out: string[] = [];
  const spec = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g;
  for (const m of src.matchAll(spec)) {
    const s = m[1] ?? "";
    // Anything under lib/adapters/ except the index (".../lib/adapters") is an adapter module.
    const isAdapterPath = /(^|\/)lib\/adapters\/.+/.test(s);
    if (isAdapterPath || SDK.test(s)) out.push(`${file}: imports "${s}"`);
  }
  return out;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

describe("adapter boundary", () => {
  it("no file outside the adapter folder imports an adapter module or a vendor SDK", () => {
    const files = walk(".")
      .map((f) => relative(".", f).split(sep).join("/"))
      .filter((f) => !f.startsWith(ADAPTER_DIR + "/"))
      .filter((f) => !SKIP_PREFIX.some((p) => f.startsWith(p)))
      .filter((f) => f !== "tests/tools/adapter-boundary.test.ts")
      .filter((f) => f !== "scripts/mail-send-test.ts"); // manual TTY-only test-send, imports the Resend adapter directly
    const violations = files.flatMap((f) => findViolations(f, readFileSync(f, "utf8")));
    expect(violations).toEqual([]);
  });

  it("no client component imports the adapters (the Resend key stays server-side, T-160)", () => {
    const files = walk("apps/web")
      .map((f) => f.split(sep).join("/"))
      .filter((f) => !f.startsWith(ADAPTER_DIR + "/"))
      .filter((f) => /^\s*["']use client["']/m.test(readFileSync(f, "utf8").slice(0, 400)));
    const bad = files.filter((f) => /from\s+["'][^"']*lib\/adapters/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });

  it("the deliberately bad fixture is caught, proving the rule can fail", () => {
    const src = readFileSync("tests/fixtures/adapter-boundary/bad-import.ts.txt", "utf8");
    const v = findViolations("apps/web/app/page.tsx", src);
    expect(v).toHaveLength(7);
    for (const needle of [
      "local/mailer",
      "adapters/registry",
      "nodemailer",
      "@aws-sdk/client-s3",
      "openid-client",
      "local/job-queue",
      "minio",
    ]) {
      expect(v.join("\n"), needle).toContain(needle);
    }
  });

  it("the folder index and unrelated imports are allowed", () => {
    expect(findViolations("a.ts", `import { getAdapters } from "@/lib/adapters";`)).toEqual([]);
    expect(findViolations("a.ts", `import { z } from "zod";`)).toEqual([]);
  });
});
