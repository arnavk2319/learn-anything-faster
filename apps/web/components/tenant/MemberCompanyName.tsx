"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { memberCompanyName } from "@/app/actions/company-name";

// not-found files get no params or request, so the slug comes from the URL (as in CompanyHomeLink) and the server
// decides whether this viewer is a verified member. Renders an empty reserved line for everyone else and while loading.
export function MemberCompanyName() {
  const { slug } = useParams<{ slug?: string }>();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!slug) return;
    let live = true;
    memberCompanyName(slug, null)
      .then((r) => live && setName(r.ok ? r.data : null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [slug]);
  // T-165: the line always exists with a fixed height, so the heading never moves when the name arrives. Everyone gets the
  // same empty, aria-hidden element on first paint; a non-member's DOM never changes from it.
  return (
    <p
      className="h-5 text-[length:var(--text-small)] leading-5 text-muted-foreground"
      aria-hidden={name ? undefined : true}
    >
      {name}
    </p>
  );
}
