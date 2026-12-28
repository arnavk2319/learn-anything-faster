// Shared learner header navigation (T-156): Home, Sign out and, for admins only, a link to the admin view.
// Presentational and server-rendered; the admin link is not emitted at all for learners.
import Link from "next/link";
import { SignOutButton } from "./SignOutButton";

const linkClass =
  "hit-area text-trail inline-flex min-h-(--hit-min) items-center px-3 text-[length:var(--text-ui)] font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none aria-[current=page]:border-b-2 aria-[current=page]:border-primary aria-[current=page]:text-primary";

export function LearnerNav({
  slug,
  isAdmin,
  current,
}: {
  slug: string;
  isAdmin: boolean;
  current: "home" | "path";
}) {
  return (
    <nav
      aria-label="Learner"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-border"
    >
      <div className="flex flex-wrap items-center gap-1">
        <Link
          href={`/t/${slug}`}
          aria-current={current === "home" ? "page" : undefined}
          className={linkClass}
        >
          Home
        </Link>
        {isAdmin ? (
          <Link href={`/t/${slug}/admin`} className={linkClass}>
            Admin
          </Link>
        ) : null}
      </div>
      <SignOutButton slug={slug} />
    </nav>
  );
}
