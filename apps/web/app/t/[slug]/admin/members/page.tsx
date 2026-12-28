import { tenantResource, withAuthzPage } from "@/lib/authz";
import { AdminNav } from "@/components/admin/AdminNav";
import { InviteMembers } from "@/components/admin/InviteMembers";
import { MemberActions } from "@/components/admin/MemberActions";
import { listMembers } from "@/lib/identity/members-list";

export const metadata = { title: "Members", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const ROLE = { learner: "Learner", tenant_admin: "Admin" } as const;
const STATUS = { invited: "Invited", active: "Active", deactivated: "Deactivated" } as const;

// Non-admins get the same not-found page as an unknown tenant (guard design: denial reveals nothing).
export default withAuthzPage("members.read", tenantResource, async ({ tx, params, session }) => {
  const members = await listMembers(tx);
  return (
    <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <header className="max-w-xl">
        <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">Members</h1>
      </header>
      <AdminNav slug={params.slug} current="members" />
      <section aria-labelledby="members-h" className="flex flex-col gap-3">
        <h2 id="members-h" className="text-[length:var(--text-h2)] font-semibold">
          People in your company
        </h2>
        {members.length === 0 ? (
          <p className="text-muted-foreground">No members yet. Send your first invitation below.</p>
        ) : (
          <table className="w-full max-w-3xl border-collapse text-left">
            <thead>
              <tr className="border-b border-border text-[length:var(--text-small)] text-muted-foreground">
                <th scope="col" className="py-2 pr-4 font-medium">
                  Email
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Role
                </th>
                <th scope="col" className="py-2 pr-4 font-medium">
                  Status
                </th>
                <th scope="col" className="py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.id} className="border-b border-border">
                  <td className="py-2 pr-4">{m.email}</td>
                  <td className="py-2 pr-4">{ROLE[m.role]}</td>
                  <td className="py-2 pr-4">{STATUS[m.status]}</td>
                  <td className="py-2">
                    {m.id === session.membershipId ? null : (
                      <MemberActions
                        slug={params.slug}
                        id={m.id}
                        email={m.email}
                        status={m.status}
                      />
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="invite-h" className="flex flex-col gap-3">
        <h2 id="invite-h" className="text-[length:var(--text-h2)] font-semibold">
          Invite a member
        </h2>
        <InviteMembers slug={params.slug} />
      </section>
    </main>
  );
});
