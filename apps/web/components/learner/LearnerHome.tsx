// Presentational learner home (T-154). Server-rendered; all data arrives as props. Own progress only.
import Link from "next/link";
import { ProgressBar } from "@/components/ui/progress";
import { buttonVariants } from "@/components/ui/button";
import type { LearnerPath } from "@/lib/learner/home";
import { SignOutButton } from "./SignOutButton";

const dateFmt = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeZone: "UTC" });

export function PathCard({ path }: { path: LearnerPath }) {
  const pct = path.total === 0 ? 0 : Math.round((path.done / path.total) * 100);
  const title = `${path.fromName} to ${path.toName}`;
  return (
    <li className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5 shadow-1">
      <div>
        <h3 className="text-[length:var(--text-ui)] font-semibold">{title}</h3>
        <p className="text-[length:var(--text-small)] text-muted-foreground">
          Assigned {dateFmt.format(path.assignedAt)}
        </p>
      </div>
      <ProgressBar value={pct} label={`${title} progress`} />
      <p className="text-[length:var(--text-small)]">
        {path.done} of {path.total} topics done
      </p>
      <Link
        href={path.roadmapHref}
        className="hit-area text-trail inline-flex min-h-(--hit-min) items-center font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
      >
        View roadmap
      </Link>
    </li>
  );
}

export function LearnerHome({
  slug,
  orgName,
  isAdmin,
  paths,
}: {
  slug: string;
  orgName: string;
  isAdmin: boolean;
  paths: LearnerPath[];
}) {
  return (
    <main className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">
            Your learning paths
          </h1>
          <p className="mt-2 text-muted-foreground">at {orgName}</p>
        </div>
        <nav aria-label="Account" className="flex items-center gap-2">
          {isAdmin ? (
            <Link href={`/t/${slug}/admin`} className={buttonVariants({ variant: "ghost" })}>
              Admin
            </Link>
          ) : null}
          <SignOutButton slug={slug} />
        </nav>
      </header>
      <section aria-labelledby="assigned-h" className="flex flex-col gap-3">
        <h2 id="assigned-h" className="text-[length:var(--text-h2)] font-semibold">
          Assigned by your company
        </h2>
        {paths.length === 0 ? (
          <div className="max-w-md rounded-lg border border-border bg-card p-6">
            <p className="text-[length:var(--text-ui)] font-medium">
              Your company has not assigned a path yet
            </p>
            <p className="mt-1 text-muted-foreground">Check back soon.</p>
          </div>
        ) : (
          <ul className="grid gap-4 md:grid-cols-2">
            {paths.map((p) => (
              <PathCard key={p.id} path={p} />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
