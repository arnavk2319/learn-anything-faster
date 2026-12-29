"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// not-found files receive no params, so the slug comes from the URL the viewer already typed. Signed-out viewers are
// sent on to that company's sign-in by the learner home itself.
export function CompanyHomeLink() {
  const { slug } = useParams<{ slug?: string }>();
  if (!slug) return null;
  return (
    <Link
      href={`/t/${slug}`}
      className={cn(buttonVariants({ variant: "primary" }), "no-underline")}
    >
      Back to your learning paths
    </Link>
  );
}
