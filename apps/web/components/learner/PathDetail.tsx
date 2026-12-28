// Presentational assigned path detail (T-155). Server-rendered shell; the done toggles are a client island.
// Own progress only: no member names or emails reach this component.
import Link from "next/link";
import type { PathDetail as PathDetailData } from "@/lib/learner/path-detail";
import { LearnerNav } from "./LearnerNav";
import { PathTopics } from "./PathTopics";

export function PathDetail({
  slug,
  isAdmin,
  from,
  to,
  detail,
}: {
  slug: string;
  isAdmin: boolean;
  from: string;
  to: string;
  detail: PathDetailData;
}) {
  return (
    <main className="flex flex-1 flex-col gap-6 px-4 pt-4 pb-12 md:px-16 md:pt-6">
      <LearnerNav slug={slug} isAdmin={isAdmin} current="path" />
      <header className="flex flex-col gap-2">
        <Link
          href={`/t/${slug}`}
          className="hit-area text-trail inline-flex min-h-(--hit-min) items-center font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
        >
          Your learning paths
        </Link>
        <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">
          {detail.fromName} to {detail.toName}
        </h1>
      </header>
      {detail.topics.length === 0 ? (
        <div className="max-w-md rounded-lg border border-border bg-card p-6">
          <p className="text-[length:var(--text-ui)] font-medium">This path has no topics yet</p>
          <p className="mt-1 text-muted-foreground">Check back soon.</p>
        </div>
      ) : (
        <PathTopics
          slug={slug}
          from={from}
          to={to}
          topics={detail.topics}
          roadmapHref={detail.roadmapHref}
        />
      )}
    </main>
  );
}
