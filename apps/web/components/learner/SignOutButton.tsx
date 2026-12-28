"use client";
// The only client code on the learner home: posts to the existing logout route, then returns to the login page.
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function SignOutButton({ slug }: { slug: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch(`/t/${slug}/auth/logout`, { method: "POST" });
      if (res.ok) {
        window.location.assign(`/t/${slug}/login`);
        return;
      }
      setFailed(true);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <span className="flex items-center gap-2">
      {failed ? (
        <span role="alert" className="text-[length:var(--text-small)] text-destructive">
          Could not sign out. Try again.
        </span>
      ) : null}
      <Button variant="secondary" disabled={busy} onClick={signOut}>
        Sign out
      </Button>
    </span>
  );
}
