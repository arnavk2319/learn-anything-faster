// Explicit allowlist of files under apps/web that are exempt from the guard check (T-135 design s6 A4).
// Exact repo-relative paths, no globs, reason required. Changes here need human review (CODEOWNERS is human-only).
export interface PublicRoute {
  file: string;
  reason: string;
}

export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  {
    file: "apps/web/app/t/[slug]/auth/request/route.ts",
    reason: "sign-in link request, no session yet",
  },
  {
    file: "apps/web/app/t/[slug]/auth/verify/route.ts",
    reason: "sign-in link redemption, creates the session",
  },
  {
    file: "apps/web/app/t/[slug]/auth/logout/route.ts",
    reason: "ends the caller's own session, no tenant data",
  },
  {
    file: "apps/web/app/t/[slug]/auth/logout-all/route.ts",
    reason: "ends the caller's own sessions, no tenant data",
  },
  {
    file: "apps/web/app/t/[slug]/login/page.tsx",
    reason: "login page, shown before a session exists",
  },
  {
    file: "apps/web/app/t/[slug]/login/verify/page.tsx",
    reason: "login confirmation page, before a session exists",
  },
  {
    file: "apps/web/app/t/[slug]/auth/accept-invite/route.ts",
    reason: "invitation redemption by single-use token, creates the session (T-134)",
  },
  {
    file: "apps/web/app/t/[slug]/invite/page.tsx",
    reason: "invitation confirmation page, shown before a session exists (T-134)",
  },
  {
    file: "apps/web/app/actions/forms.ts",
    reason: "public marketing capture forms, no tenant data",
  },
];
