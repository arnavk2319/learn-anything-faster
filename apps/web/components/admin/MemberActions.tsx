"use client";
// Deactivate / Reactivate for one members-table row (T-152 design 7). Deactivate asks for confirmation in a native
// modal dialog; the page hides this component on the caller's own row. States: idle, confirming, working, error.
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

type Props = {
  slug: string;
  id: string;
  email: string;
  status: "invited" | "active" | "deactivated";
};

export function MemberActions({ slug, id, email, status }: Props) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const deactivating = status !== "deactivated";

  async function run() {
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch(
        `/t/${slug}/api/members/${id}/${deactivating ? "deactivate" : "reactivate"}`,
        { method: "POST" },
      );
      if (res.ok) {
        dialog.current?.close();
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setError(
        body.error === "last_admin"
          ? "You cannot remove the last active admin."
          : body.error === "limit_reached"
            ? "Your seat limit is reached."
            : res.status === 429
              ? "Too many changes. Try again later."
              : "Something went wrong. Try again.",
      );
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        aria-label={`${deactivating ? "Deactivate" : "Reactivate"} ${email}`}
        onClick={() => {
          setError(undefined);
          if (deactivating) dialog.current?.showModal();
          else void run();
        }}
      >
        {deactivating ? "Deactivate" : "Reactivate"}
      </Button>
      {!deactivating && error ? (
        <p role="alert" className="mt-1 text-[length:var(--text-small)] text-destructive">
          {error}
        </p>
      ) : null}
      <dialog
        ref={dialog}
        aria-labelledby={`deact-${id}-h`}
        className="m-auto max-w-sm rounded-lg border border-border bg-card p-5 text-card-foreground backdrop:bg-black/40"
      >
        <h3 id={`deact-${id}-h`} className="text-[length:var(--text-h2)] font-semibold">
          Deactivate this member?
        </h3>
        <p className="mt-2 text-muted-foreground">
          {email} is signed out straight away and cannot sign in until you reactivate them. Their
          progress is kept.
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-[length:var(--text-small)] text-destructive">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => dialog.current?.close()}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={busy} onClick={() => void run()}>
            {busy ? "Deactivating" : "Deactivate"}
          </Button>
        </div>
      </dialog>
    </>
  );
}
