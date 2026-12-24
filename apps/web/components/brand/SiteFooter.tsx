import Link from "next/link";
import { b2bEnabled } from "@/lib/b2b/flag";

// Renders nothing unless B2B_ENABLED, so B2C pages are unchanged. The only entry point to /for-teams.
export function SiteFooter() {
  if (!b2bEnabled()) return null;
  return (
    <footer className="flex shrink-0 items-center px-4 py-6 md:px-16">
      <Link href="/for-teams" className="text-[length:var(--text-ui)]">
        For teams
      </Link>
    </footer>
  );
}
