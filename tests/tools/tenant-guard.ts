// Static tenant-isolation guard (ADR-0021 s2, T-130 design s5). Pure: scanSource(path, text) -> violations.
import { posix } from "node:path";

export interface Violation {
  rule: string;
  file: string;
  line: number;
}

const DRIVER_IMPORT =
  /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["'](drizzle-orm\/(?:neon-serverless|neon-http|node-postgres)(?:\/[^"']*)?|pg|@neondatabase\/serverless)["']/g;
const SPEC = /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)["']([^"']+)["']/g;

const under = (file: string, ...prefixes: string[]) => prefixes.some((p) => file.startsWith(p));

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/** Resolves an import specifier to a repo-relative path when it is relative or the "@/" alias (apps/web). */
function resolveSpec(file: string, spec: string): string | null {
  if (spec.startsWith("@/")) return posix.join("apps/web", spec.slice(2));
  if (spec.startsWith(".")) return posix.normalize(posix.join(posix.dirname(file), spec));
  return null;
}

export function scanSource(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  const add = (rule: string, index: number) => out.push({ rule, file, line: lineOf(text, index) });
  const inLibDb = under(file, "apps/web/lib/db/");
  const inDbOrScripts = under(file, "apps/web/db/", "scripts/", "apps/web/drizzle.config");

  // G1: SET app.tenant_id, or SET LOCAL with template interpolation.
  for (const m of text.matchAll(/\bset\s+(?:session\s+)?app\.tenant_id/gi)) add("G1", m.index);
  for (const m of text.matchAll(/\bset\s+local\b[^;`]*\$\{/gi)) add("G1", m.index);

  // G2: set_config whose third argument is not the literal true.
  for (const m of text.matchAll(/set_config\s*\(([^)]*)\)/gi)) {
    const third = (m[1] ?? "").split(",")[2]?.trim();
    if (third !== "true") add("G2", m.index);
  }

  // G3: one-shot neon() outside the helper.
  if (!inLibDb) {
    for (const m of text.matchAll(/(?<![\w.])neon\s*\(/g)) add("G3", m.index);
  }

  // G4: .transaction( on a drizzle neon-http instance (statically imported in the same file).
  if (/from\s+["']drizzle-orm\/neon-http["']/.test(text)) {
    for (const m of text.matchAll(/\.transaction\s*\(/g)) add("G4", m.index);
  }

  // G5: raw driver clients and the owner db module.
  if (!inLibDb && !inDbOrScripts) {
    for (const m of text.matchAll(DRIVER_IMPORT)) add("G5", m.index);
    for (const m of text.matchAll(SPEC)) {
      const r = resolveSpec(file, m[1] ?? "");
      if (r === "apps/web/db" || r === "apps/web/db/index") add("G5", m.index);
    }
  }

  // G6: .raw or TenantRawTx without a "// tenant-raw:" comment on the same or previous line.
  // The helper itself (lib/db) defines and re-exports the type; the rule polices its consumers.
  const lines = text.split("\n");
  lines.forEach((l, i) => {
    if (inLibDb) return;
    if (!/\.raw\b|\bTenantRawTx\b/.test(l)) return;
    if (/\/\/\s*tenant-raw:/.test(l) || /\/\/\s*tenant-raw:/.test(lines[i - 1] ?? "")) return;
    out.push({ rule: "G6", file, line: i + 1 });
  });

  // G7: owner connection string read.
  if (!inDbOrScripts && file !== "apps/web/lib/db/config.ts") {
    for (const m of text.matchAll(/process\.env\.DATABASE_URL\b/g)) add("G7", m.index);
  }
  return out;
}
