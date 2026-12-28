import Link from "next/link";

const ITEMS = [
  { href: "", label: "Settings", key: "settings" },
  { href: "/members", label: "Members", key: "members" },
  { href: "/paths", label: "Paths", key: "paths" },
] as const;

export function AdminNav({
  slug,
  current,
}: {
  slug: string;
  current: "settings" | "members" | "paths";
}) {
  return (
    <nav aria-label="Admin" className="flex flex-wrap gap-1 border-b border-border">
      {ITEMS.map((i) => (
        <Link
          key={i.key}
          href={`/t/${slug}/admin${i.href}`}
          aria-current={i.key === current ? "page" : undefined}
          className="hit-area text-trail inline-flex min-h-(--hit-min) items-center px-3 text-[length:var(--text-ui)] font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none aria-[current=page]:border-b-2 aria-[current=page]:border-primary aria-[current=page]:text-primary"
        >
          {i.label}
        </Link>
      ))}
      <Link
        href={`/t/${slug}`}
        className="hit-area text-trail ml-auto inline-flex min-h-(--hit-min) items-center px-3 text-[length:var(--text-ui)] font-medium hover:underline focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
      >
        Learner view
      </Link>
    </nav>
  );
}
