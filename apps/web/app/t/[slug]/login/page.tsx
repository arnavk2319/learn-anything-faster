import { notFound } from "next/navigation";
import { LoginForm } from "@/components/auth/LoginForm";
import { TenantBar } from "@/components/tenant/TenantBar";
import { b2bEnabled } from "@/lib/b2b/flag";
import { parseSlugFromPath, resolveTenant } from "@/lib/tenant/resolve";

export const metadata = { title: "Sign in", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic"; // flag and tenant are read at request time

export default async function LoginPage({ params }: { params: Promise<{ slug: string }> }) {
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
          <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">Sign in</h1>
          <p className="mt-3 text-muted-foreground">
            Enter your work email. We email you a link that works once.
          </p>
        </header>
        <section aria-label="Sign in" className="max-w-md">
          <LoginForm slug={slug} />
        </section>
      </main>
    </>
  );
}
