import type { ReactNode } from "react";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { SiteHeader } from "@/components/brand/SiteHeader";

// Same shell as (marketing) but with no loading.tsx: a streamed Suspense boundary would commit a 200 before the
// B2B_ENABLED check can 404 the page.
export default function TeamsLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      {children}
      <SiteFooter />
    </>
  );
}
