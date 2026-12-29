import { tenantResource, withAuthzPage } from "@/lib/authz";
import { AdminNav } from "@/components/admin/AdminNav";
import { InviteMembers } from "@/components/admin/InviteMembers";
import { MemberActions } from "@/components/admin/MemberActions";
import Link from "next/link";
import { TenantBar } from "@/components/tenant/TenantBar";
import { EXPORT_ROW_CAP, TOO_MANY_MESSAGE } from "@/lib/members/csv";
import {
  listMemberProgress,
  parseMemberQuery,
  type MemberSort,
  type SortDir,
} from "@/lib/members/progress-list";

export const metadata = { title: "Members", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const ROLE = { learner: "Learner", tenant_admin: "Admin" } as const;
// T-162: edge fades that show only while content is hidden past that edge (cover gradients scroll with the content,
// shadow gradients stay put), so a clipped column never looks like the end of the table. Theme tokens only.
const SCROLL_CUE =
  "bg-no-repeat [background-attachment:local,local,scroll,scroll] [background-image:linear-gradient(to_right,var(--background)_30%,transparent),linear-gradient(to_left,var(--background)_30%,transparent),linear-gradient(to_right,var(--muted-foreground),transparent),linear-gradient(to_left,var(--muted-foreground),transparent)] [background-position:left_center,right_center,left_center,right_center] [background-size:2.5rem_100%,2.5rem_100%,0.75rem_100%,0.75rem_100%]";

const SORT_LINK =
  "hit-area text-trail inline-flex min-h-(--hit-min) items-center hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none";
const STATUS = { invited: "Invited", active: "Active", deactivated: "Deactivated" } as const;

// Non-admins get the same not-found page as an unknown tenant (guard design: denial reveals nothing).
export default withAuthzPage(
  "members.read",
  tenantResource,
  async ({ tx, params, session, req }) => {
    const q = parseMemberQuery(Object.fromEntries(new URL(req.url).searchParams));
    const data = await listMemberProgress(tx, q);
    const members = data.rows;
    const href = (over: { page?: number; sort?: MemberSort; dir?: SortDir }) => {
      const n = { ...q, ...over };
      return `/t/${params.slug}/admin/members?page=${n.page}&sort=${n.sort}&dir=${n.dir}`;
    };
    const flip = (s: MemberSort): SortDir => (q.sort === s && q.dir === "asc" ? "desc" : "asc");
    const arrow = (s: MemberSort) =>
      q.sort === s ? (q.dir === "asc" ? " (ascending)" : " (descending)") : "";
    const fmt = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "Never");
    return (
      <>
        <TenantBar tenantId={tx.tenantId} />
        <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
          <header className="max-w-xl">
            <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">Members</h1>
          </header>
          <AdminNav slug={params.slug} current="members" />
          <section aria-labelledby="members-h" className="flex min-w-0 flex-col gap-3">
            <h2 id="members-h" className="text-[length:var(--text-h2)] font-semibold">
              People in your company
            </h2>
            {members.length === 0 ? (
              <p className="text-muted-foreground">
                No members yet. Send your first invitation below.
              </p>
            ) : (
              <div
                role="region"
                aria-label="Members table"
                tabIndex={0}
                className={`${SCROLL_CUE} relative w-full max-w-5xl min-w-0 overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
              >
                <table className="w-full min-w-max border-collapse text-left">
                  <thead>
                    <tr className="border-b border-border text-[length:var(--text-small)] text-muted-foreground">
                      <th
                        scope="col"
                        className="py-2 pr-4 font-medium"
                        aria-sort={
                          q.sort === "name"
                            ? q.dir === "asc"
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                      >
                        <Link
                          href={href({ sort: "name", dir: flip("name"), page: 1 })}
                          className={SORT_LINK}
                        >
                          Email{arrow("name")}
                        </Link>
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Role
                      </th>
                      <th scope="col" className="py-2 pr-4 font-medium">
                        Status
                      </th>
                      {data.paths.map((p) => (
                        <th key={p.label} scope="col" className="py-2 pr-4 font-medium">
                          {p.label}
                        </th>
                      ))}
                      <th
                        scope="col"
                        className="py-2 pr-4 font-medium"
                        aria-sort={
                          q.sort === "last_active"
                            ? q.dir === "asc"
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                      >
                        <Link
                          href={href({ sort: "last_active", dir: flip("last_active"), page: 1 })}
                          className={SORT_LINK}
                        >
                          Last active{arrow("last_active")}
                        </Link>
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
                        {data.paths.map((p, i) => (
                          <td key={p.label} className="py-2 pr-4">
                            {p.total === 0 ? "-" : `${m.done[i]} of ${p.total}`}
                          </td>
                        ))}
                        <td className="py-2 pr-4">{fmt(m.lastActive)}</td>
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
              </div>
            )}
            {data.total === 0 ? null : data.total > EXPORT_ROW_CAP ? (
              <p
                aria-disabled="true"
                className="text-[length:var(--text-small)] text-muted-foreground"
              >
                Export CSV is unavailable. {TOO_MANY_MESSAGE}
              </p>
            ) : (
              <p>
                <a href={`/t/${params.slug}/api/members/export`} download className={SORT_LINK}>
                  Export CSV
                </a>
              </p>
            )}
            {data.paths.length === 0 && members.length > 0 ? (
              <p className="text-[length:var(--text-small)] text-muted-foreground">
                No paths are assigned yet, so there is no progress to show. Assign one on the Paths
                tab.
              </p>
            ) : null}
            {data.pageCount > 1 ? (
              <nav
                aria-label="Pages"
                className="flex items-center gap-4 text-[length:var(--text-small)]"
              >
                {q.page > 1 ? (
                  <Link href={href({ page: q.page - 1 })} className={SORT_LINK}>
                    Previous page
                  </Link>
                ) : null}
                <span>
                  Page {Math.min(q.page, data.pageCount)} of {data.pageCount} ({data.total} members)
                </span>
                {q.page < data.pageCount ? (
                  <Link href={href({ page: q.page + 1 })} className={SORT_LINK}>
                    Next page
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </section>
          <section aria-labelledby="invite-h" className="flex flex-col gap-3">
            <h2 id="invite-h" className="text-[length:var(--text-h2)] font-semibold">
              Invite a member
            </h2>
            <InviteMembers slug={params.slug} />
          </section>
        </main>
      </>
    );
  },
);
