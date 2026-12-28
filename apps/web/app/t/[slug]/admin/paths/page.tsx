import { tenantResource, withAuthzPage } from "@/lib/authz";
import { AdminNav } from "@/components/admin/AdminNav";
import { AssignPaths } from "@/components/admin/AssignPaths";
import { TenantBar } from "@/components/tenant/TenantBar";
import { sharedDb } from "@/lib/db";
import { getCatalog } from "@/lib/roadmap/catalog";

export const metadata = { title: "Paths", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// Non-admins get the same not-found page as an unknown tenant (guard design: denial reveals nothing).
export default withAuthzPage("paths.assign", tenantResource, async ({ tx, params }) => {
  const catalog = await getCatalog(await sharedDb());
  const options = catalog
    .filter((e) => e.status === "live")
    .map((e) => ({ from: e.from, to: e.to, label: `${e.fromName} to ${e.toName}` }));
  return (
    <>
      <TenantBar tenantId={tx.tenantId} />
      <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
        <header className="max-w-xl">
          <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">Paths</h1>
        </header>
        <AdminNav slug={params.slug} current="paths" />
        <AssignPaths slug={params.slug} options={options} />
      </main>
    </>
  );
});
