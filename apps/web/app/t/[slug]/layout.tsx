import { notFound } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import "./tenant-theme.css";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { SiteHeader } from "@/components/brand/SiteHeader";
import { b2bEnabled } from "@/lib/b2b/flag";
import { getBranding, type TenantBranding } from "@/lib/tenant/branding";
import { parseSlugFromPath, resolveTenant } from "@/lib/tenant/resolve";

// T-158: no company name or logo here; the layout runs before any guard. Public routes and guarded pages render
// TenantBar themselves.
// Same shell as the teams pages, no loading.tsx: a streamed boundary would commit a 200 before the
// B2B_ENABLED / unknown-tenant 404 can fire. Branding failures fall back to the default theme, never an error.
// T-154: the flag and unknown-tenant 404 are decided here, before any child loading.tsx boundary streams a 200.
async function loadBranding(rawSlug: string): Promise<TenantBranding | null> {
  if (!b2bEnabled()) notFound();
  const slug = parseSlugFromPath(`/t/${encodeURIComponent(rawSlug)}`);
  if (!slug) notFound();
  let tenantId: Awaited<ReturnType<typeof resolveTenant>>;
  try {
    tenantId = await resolveTenant(slug);
  } catch {
    return null;
  }
  if (!tenantId.ok) notFound();
  try {
    return await getBranding(tenantId.tenantId);
  } catch {
    return null;
  }
}

export default async function TenantLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const branding = await loadBranding((await params).slug);
  const accent = branding?.accentColor ?? null;
  return (
    <>
      <SiteHeader hideNav />
      <div
        className="tenant-theme flex flex-1 flex-col"
        data-accent={accent ? "custom" : undefined}
        style={accent ? ({ "--tenant-accent": accent } as CSSProperties) : undefined}
      >
        {children}
      </div>
      <SiteFooter hideTeamsLink />
    </>
  );
}
