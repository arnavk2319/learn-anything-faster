"use client";
// Confirm page for the emailed invitation (T-134). The token is read from the URL fragment (never sent to a server) and
// redeemed by POST only when the person clicks Continue, so mail scanners that GET the link cannot burn it.
// States: loading, missing link, ready, signing in, invalid or expired, error.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Status = "loading" | "missing" | "ready" | "signing" | "invalid" | "error";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function AcceptInvite({ slug }: { slug: string }) {
  const [status, setStatus] = useState<Status>("loading");
  const [token, setToken] = useState("");

  useEffect(() => {
    const t = new URLSearchParams(window.location.hash.slice(1)).get("t") ?? "";
    // Drop the fragment from the address bar and history entry once read.
    window.history.replaceState(null, "", window.location.pathname);
    if (TOKEN.test(t)) {
      setToken(t);
      setStatus("ready");
    } else setStatus("missing");
  }, []);

  async function onContinue() {
    if (status === "signing") return;
    setStatus("signing");
    try {
      const res = await fetch(`/t/${slug}/auth/accept-invite`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok) {
        window.location.assign(`/t/${slug}`);
        return;
      }
      setStatus(res.status === 400 ? "invalid" : "error");
    } catch {
      setStatus("error");
    }
  }

  if (status === "loading") {
    return (
      <p role="status" className="text-muted-foreground">
        Checking your link
      </p>
    );
  }
  if (status === "missing" || status === "invalid") {
    return (
      <div role="alert" className="rounded-lg border border-border bg-card p-6">
        <p className="text-[length:var(--text-ui)] font-medium">This link does not work</p>
        <p className="mt-1 text-muted-foreground">
          It may have been used already or have expired. Ask your admin to send a new invitation, or{" "}
          <a className="underline" href={`/t/${slug}/login`}>
            sign in
          </a>
          .
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted-foreground">Continue to join and sign in on this device.</p>
      {status === "error" ? (
        <p role="alert" className="text-[length:var(--text-small)] text-destructive">
          Something went wrong. Try again.
        </p>
      ) : null}
      <Button size="lg" onClick={onContinue} disabled={status === "signing"} className="self-start">
        {status === "signing" ? "Joining" : "Join"}
      </Button>
    </div>
  );
}
