import Link from "next/link";
import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const NOT_FOUND_TITLE = "We can't find that page";

// Presentational not-found body shared by the public and company pages. Copy is generic on purpose: it never says
// why the page is missing (missing, denied, deactivated), so a denied object looks the same as a nonexistent one.
export function NotFoundPanel({
  message,
  links = [],
  eyebrow,
  children,
}: {
  message: string;
  links?: { href: string; label: string }[];
  eyebrow?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      {eyebrow}
      <h1 className="text-[length:var(--text-h1)] leading-[1.15] font-bold">{NOT_FOUND_TITLE}</h1>
      <p className="max-w-md text-muted-foreground">{message}</p>
      <div className="flex flex-wrap gap-3">
        {links.map((l, i) => (
          <Link
            key={l.href}
            href={l.href}
            className={cn(
              buttonVariants({ variant: i === 0 ? "primary" : "secondary" }),
              "no-underline",
            )}
          >
            {l.label}
          </Link>
        ))}
        {children}
      </div>
    </main>
  );
}
