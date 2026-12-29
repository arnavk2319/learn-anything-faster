import type { Metadata } from "next";
import { NotFoundPanel } from "@/components/brand/NotFoundPanel";
import { CompanyHomeLink } from "@/components/tenant/CompanyHomeLink";

export const metadata: Metadata = { title: "Not found", robots: { index: false, follow: false } };

// T-163: rendered inside the company layout (header without public nav, footer without For teams). One component for
// every denied or missing object, so the two are identical. No company name: a viewer who is not a member must not
// see it (T-158), and not-found files get no params to resolve it from.
export default function CompanyNotFound() {
  return (
    <NotFoundPanel message="Check the address, or go back to your learning paths.">
      <CompanyHomeLink />
    </NotFoundPanel>
  );
}
