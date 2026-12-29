import type { Metadata } from "next";
import { NotFoundPanel } from "@/components/brand/NotFoundPanel";
import { SiteFooter } from "@/components/brand/SiteFooter";
import { SiteHeader } from "@/components/brand/SiteHeader";

export const metadata: Metadata = { title: "Not found", robots: { index: false, follow: false } };

// Root not-found (T-163). Also the answer for an unknown company slug: it carries no company name by design.
export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <NotFoundPanel
        message="Check the address, or pick one of these."
        links={[
          { href: "/roadmaps", label: "Browse roadmaps" },
          { href: "/learn", label: "Learn" },
        ]}
      />
      <SiteFooter />
    </>
  );
}
