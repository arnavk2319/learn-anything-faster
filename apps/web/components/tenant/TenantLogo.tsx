// Tenant logo (T-152 design 5). Presentational and server-rendered. The URL is re-validated here with parseLogoUrl
// (stale or out-of-band rows render the org name instead). Never next/image: its optimiser would fetch an admin-chosen
// URL on our server. The viewer's browser loads it with no referrer and no credentials.
import { parseLogoUrl } from "@/lib/tenant/logo-url";

export function TenantLogo({ logoUrl, orgName }: { logoUrl: string | null; orgName: string }) {
  const parsed = logoUrl ? parseLogoUrl(logoUrl) : null;
  if (!parsed?.ok) return <span className="font-semibold">{orgName}</span>;
  return (
    <img
      src={parsed.href}
      alt={`${orgName} logo`}
      height={32}
      width="auto"
      referrerPolicy="no-referrer"
      loading="lazy"
      decoding="async"
      className="h-8 w-auto max-w-48 object-contain"
    />
  );
}
