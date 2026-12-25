"use client";
// Invite form and pending list for the admin console (T-137), over the T-134 routes.
// States: list loading, empty, error; form idle, validation, sending, sent, limit, error.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, inputClass } from "@/components/forms/FormField";
import { CreateInviteBodySchema } from "@/lib/identity/invite-schemas";

interface Pending {
  id: string;
  email: string;
  role: "learner" | "tenant_admin";
  expiresAt: string;
  state: "pending" | "expired";
}
type ListState = { s: "loading" } | { s: "error" } | { s: "ready"; items: Pending[] };
type FormStatus = "idle" | "sending" | "sent" | "limit" | "error";

const ROLE_LABEL = { learner: "Learner", tenant_admin: "Admin" } as const;

export function InviteMembers({ slug }: { slug: string }) {
  const base = `/t/${slug}/api/invitations`;
  const [list, setList] = useState<ListState>({ s: "loading" });
  const [status, setStatus] = useState<FormStatus>("idle");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"learner" | "tenant_admin">("learner");
  const [error, setError] = useState<string | undefined>();
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(base, { cache: "no-store" });
      if (!res.ok) return setList({ s: "error" });
      const body = (await res.json()) as { invitations: Pending[] };
      setList({ s: "ready", items: body.invitations });
    } catch {
      setList({ s: "error" });
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "sending") return;
    const parsed = CreateInviteBodySchema.safeParse({ email, role });
    if (!parsed.success) {
      setError("Enter a work email address");
      return;
    }
    setError(undefined);
    setStatus("sending");
    try {
      const res = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      if (res.status === 202) {
        setStatus("sent");
        setEmail("");
        void load();
      } else setStatus(res.status === 409 || res.status === 429 ? "limit" : "error");
    } catch {
      setStatus("error");
    }
  }

  async function revoke(id: string) {
    setBusyId(id);
    try {
      const res = await fetch(`${base}/${id}`, { method: "DELETE" });
      if (res.ok) await load();
      else setList({ s: "error" });
    } catch {
      setList({ s: "error" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <form
        onSubmit={onSubmit}
        noValidate
        aria-label="Invite a member"
        className="flex max-w-md flex-col gap-4"
      >
        <FormField id="invite-email" label="Work email" error={error}>
          <input
            id="invite-email"
            name="email"
            type="email"
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "invite-email-error" : undefined}
            className={inputClass}
          />
        </FormField>
        <FormField id="invite-role" label="Role">
          <select
            id="invite-role"
            name="role"
            value={role}
            onChange={(e) => setRole(e.target.value as "learner" | "tenant_admin")}
            className={inputClass}
          >
            <option value="learner">Learner</option>
            <option value="tenant_admin">Admin</option>
          </select>
        </FormField>
        {status === "sent" ? (
          <p role="status" className="text-[length:var(--text-small)] text-muted-foreground">
            Invitation sent. It works once and expires in 7 days.
          </p>
        ) : null}
        {status === "limit" ? (
          <p role="alert" className="text-[length:var(--text-small)] text-destructive">
            Invitation limit reached. Revoke some pending invitations or try again later.
          </p>
        ) : null}
        {status === "error" ? (
          <p role="alert" className="text-[length:var(--text-small)] text-destructive">
            Something went wrong. Try again.
          </p>
        ) : null}
        <Button type="submit" size="lg" disabled={status === "sending"} className="self-start">
          {status === "sending" ? "Sending" : "Send invitation"}
        </Button>
      </form>

      <section aria-labelledby="pending-h" className="flex flex-col gap-3">
        <h2 id="pending-h" className="text-[length:var(--text-h2)] font-semibold">
          Pending invitations
        </h2>
        {list.s === "loading" ? (
          <p role="status" className="text-muted-foreground">
            Loading invitations
          </p>
        ) : list.s === "error" ? (
          <div role="alert" className="rounded-lg border border-border bg-card p-4">
            <p className="font-medium">Could not load invitations</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : list.items.length === 0 ? (
          <p className="text-muted-foreground">No pending invitations.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {list.items.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-4 p-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{i.email}</p>
                  <p className="text-[length:var(--text-small)] text-muted-foreground">
                    {ROLE_LABEL[i.role]}
                    {i.state === "expired" ? ", expired" : ""}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busyId === i.id}
                  aria-label={`Revoke invitation for ${i.email}`}
                  onClick={() => void revoke(i.id)}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
