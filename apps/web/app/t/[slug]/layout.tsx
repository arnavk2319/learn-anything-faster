import type { ReactNode } from "react";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { SiteHeader } from "@/components/brand/SiteHeader";

// Same shell as the teams pages, no loading.tsx: a streamed boundary would commit a 200 before the
// B2B_ENABLED / unknown-tenant 404 can fire.
export default function TenantLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      {children}
      <SiteFooter />
    </>
  );
}
