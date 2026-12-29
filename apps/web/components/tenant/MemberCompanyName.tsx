"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { memberCompanyName } from "@/app/actions/company-name";

// not-found files get no params or request, so the slug comes from the URL (as in CompanyHomeLink) and the server
// decides whether this viewer is a verified member. Renders nothing for everyone else and while loading.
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
  if (!name) return null;
  return <p className="text-[length:var(--text-small)] text-muted-foreground">{name}</p>;
}
