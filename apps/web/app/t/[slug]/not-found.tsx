import type { Metadata } from "next";
import { NotFoundPanel } from "@/components/brand/NotFoundPanel";
import { MemberCompanyName } from "@/components/tenant/MemberCompanyName";
import { CompanyHomeLink } from "@/components/tenant/CompanyHomeLink";

export const metadata: Metadata = { title: "Not found", robots: { index: false, follow: false } };

// T-163: rendered inside the company layout (header without public nav, footer without For teams). One component for
// every denied or missing object, so the two are identical. The company name (T-164) is added client-side by a server
// action only for a verified member of this company, so it is never in the server HTML (T-158).
export default function CompanyNotFound() {
  return (
    <NotFoundPanel
      message="Check the address, or go back to your learning paths."
      eyebrow={<MemberCompanyName />}
    >
      <CompanyHomeLink />
    </NotFoundPanel>
  );
}
