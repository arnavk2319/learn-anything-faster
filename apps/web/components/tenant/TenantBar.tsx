// Company name/logo bar (T-158). Rendered only by public routes (login, verify, invite) and from inside guarded
// pages, never by the tenant layout, which runs before any guard and cannot tell a tenant B session from anyone.
// Branding failures render nothing rather than an error.
import { TenantLogo } from "@/components/tenant/TenantLogo";
import { getBranding } from "@/lib/tenant/branding";

export async function TenantBar({ tenantId }: { tenantId: string }) {
  const branding = await getBranding(tenantId).catch(() => null);
  if (!branding) return null;
  return (
    <section
      aria-label="Company"
      className="flex items-center gap-3 border-b border-border px-4 py-2 md:px-16"
    >
      <TenantLogo logoUrl={branding.logoUrl} orgName={branding.name} />
      {branding.logoUrl ? (
        <span className="text-[length:var(--text-small)] text-muted-foreground">
          {branding.name}
        </span>
      ) : null}
    </section>
  );
}
