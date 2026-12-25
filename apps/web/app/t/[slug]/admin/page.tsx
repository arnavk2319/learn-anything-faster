import { eq } from "drizzle-orm";
import { tenantResource, withAuthzPage } from "@/lib/authz";
import { AdminNav } from "@/components/admin/AdminNav";
import { organisations } from "@/db/schema";

export const metadata = { title: "Settings", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// Read-only until the branding columns and update route exist (needs a migration and a design gate).
export default withAuthzPage("branding.read", tenantResource, async ({ tx, params }) => {
  const org = (await tx.from(organisations).where(eq(organisations.id, tx.tenantId))).at(0);
  return (
    <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <header className="max-w-xl">
        <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">Settings</h1>
      </header>
      <AdminNav slug={params.slug} current="settings" />
      <dl className="grid max-w-md grid-cols-[auto_1fr] gap-x-6 gap-y-3">
        <dt className="text-muted-foreground">Company name</dt>
        <dd className="font-medium">{org?.name ?? "Unavailable"}</dd>
        <dt className="text-muted-foreground">Address</dt>
        <dd className="font-medium">/t/{params.slug}</dd>
      </dl>
    </main>
  );
});
