import { notFound } from "next/navigation";
import { AcceptInvite } from "@/components/auth/AcceptInvite";
import { TenantBar } from "@/components/tenant/TenantBar";
import { b2bEnabled } from "@/lib/b2b/flag";
import { parseSlugFromPath, resolveTenant } from "@/lib/tenant/resolve";

// The token rides in the URL fragment (never sent to a server). no-referrer keeps even the page URL private.
export const metadata = {
  title: "Accept invitation",
  robots: { index: false, follow: false },
  referrer: "no-referrer" as const,
};
export const dynamic = "force-dynamic";

export default async function InvitePage({ params }: { params: Promise<{ slug: string }> }) {
  if (!b2bEnabled()) notFound();
  const { slug: raw } = await params;
  const slug = parseSlugFromPath(`/t/${encodeURIComponent(raw)}`);
  const tenant = slug ? await resolveTenant(slug) : null;
  if (!slug || !tenant?.ok) notFound();
  return (
    <>
      <TenantBar tenantId={tenant.tenantId} />
      <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
        <header className="max-w-xl">
          <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">
            Accept invitation
          </h1>
        </header>
        <section aria-label="Accept invitation" className="max-w-md">
          <AcceptInvite slug={slug} />
        </section>
      </main>
    </>
  );
}
