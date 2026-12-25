import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TenantLogo } from "./TenantLogo";

const html = (logoUrl: string | null) =>
  renderToStaticMarkup(createElement(TenantLogo, { logoUrl, orgName: "Acme" }));

describe("TenantLogo", () => {
  it("renders a safe img", () => {
    const h = html("https://cdn.acme.com/a.png");
    expect(h).toContain('src="https://cdn.acme.com/a.png"');
    expect(h.toLowerCase()).toContain('referrerpolicy="no-referrer"');
    expect(h).toContain('height="32"');
    expect(h).toContain('alt="Acme logo"');
    expect(h.toLowerCase()).not.toContain("crossorigin");
    expect(h.toLowerCase()).not.toContain("srcset");
  });
  it.each([
    null,
    "http://acme.com/a.png",
    "https://127.0.0.1/a.png",
    "javascript:alert(1)",
    'https://acme.com/a.png" onerror="x',
    "data:text/html,<script>x</script>",
  ])("renders no img and shows the org name for %s", (v) => {
    const h = html(v);
    expect(h).not.toContain("<img");
    expect(h).toContain("Acme");
  });
});

describe("no hex colours in tenant routes", () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => {
      const p = join(d, f);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  it("app/t has none", () => {
    const root = join(__dirname, "../../app/t");
    for (const f of walk(root)) {
      if (!/\.(ts|tsx|css)$/.test(f)) continue;
      expect(/#[0-9a-fA-F]{3,8}/.test(readFileSync(f, "utf8")), f).toBe(false);
    }
  });
});
