// Static authz check (T-135 design s6). Pure: scanSource(path, text) -> violations. A regex check, not a runtime net:
// an unwrapped route is blocked by CI, not denied at runtime. Only the literal wrapped form is accepted.
export interface Violation {
  rule: string;
  file: string;
  line: number;
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const lineOf = (text: string, i: number) => text.slice(0, i).split("\n").length;

export function scanSource(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  const add = (rule: string, index: number) => out.push({ rule, file, line: lineOf(text, index) });
  const inApp = file.startsWith("apps/web/app/");

  // A1: route.ts under app/t must export each HTTP method only as `export const M = withAuthz(`.
  if (file.startsWith("apps/web/app/t/") && /\/route\.ts$/.test(file)) {
    for (const m of METHODS) {
      for (const x of text.matchAll(new RegExp(`export\\s+(?:async\\s+)?function\\s+${m}\\b`, "g")))
        add("A1", x.index);
      for (const x of text.matchAll(
        new RegExp(`export\\s+const\\s+${m}\\b(?!\\s*=\\s*withAuthz\\()`, "g"),
      ))
        add("A1", x.index);
      for (const x of text.matchAll(new RegExp(`export\\s*\\{[^}]*\\b${m}\\b[^}]*\\}`, "g")))
        add("A1", x.index);
    }
  }

  // A2: page.tsx under app/t must `export default withAuthzPage(`.
  if (file.startsWith("apps/web/app/t/") && /\/page\.tsx$/.test(file)) {
    if (!/export\s+default\s+withAuthzPage\s*\(/.test(text)) add("A2", 0);
  }

  // A3: every export of a "use server" file must be wrapped by withAuthzAction.
  if (/^\s*(?:\/\/[^\n]*\n\s*)*["']use server["']/.test(text)) {
    for (const x of text.matchAll(/export\s+(?:async\s+)?function\b/g)) add("A3", x.index);
    for (const x of text.matchAll(/export\s+const\s+\w+\s*=\s*(?!withAuthzAction\()/g))
      add("A3", x.index);
    for (const x of text.matchAll(/export\s+default\s+(?!withAuthzAction\()/g)) add("A3", x.index);
    for (const x of text.matchAll(/export\s*\{/g)) add("A3", x.index);
  }

  // A6: app/ files must not import withTenant or requireTenant (the guard is the only door).
  if (inApp) {
    for (const x of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["'][^"']*["']/g)) {
      if (/\b(?:withTenant|requireTenant)\b/.test(x[1] ?? "") && !/^\s*import\s+type/.test(x[0]))
        add("A6", x.index);
    }
    for (const x of text.matchAll(/\b(?:withTenant|requireTenant)\s*\(/g)) {
      if (!/tenant-raw:/.test(text.slice(Math.max(0, x.index - 120), x.index + 120)))
        add("A6", x.index);
    }
  }
  return out;
}
