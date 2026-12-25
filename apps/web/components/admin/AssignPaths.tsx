"use client";
// Assigned paths list and "Assign path" picker for the admin console (T-147), over the /api/paths routes.
// States: list loading, empty, error; form idle, sending, duplicate, limit, error.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, inputClass } from "@/components/forms/FormField";
import type { AssignedPathT } from "@/lib/paths/schemas";

export interface PathOption {
  from: string;
  to: string;
  label: string;
}
type ListState = { s: "loading" } | { s: "error" } | { s: "ready"; items: AssignedPathT[] };
type FormStatus = "idle" | "sending" | "duplicate" | "limit" | "error";

export function AssignPaths({ slug, options }: { slug: string; options: PathOption[] }) {
  const base = `/t/${slug}/api/paths`;
  const [list, setList] = useState<ListState>({ s: "loading" });
  const [status, setStatus] = useState<FormStatus>("idle");
  const [choice, setChoice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(base, { cache: "no-store" });
      if (!res.ok) return setList({ s: "error" });
      const body = (await res.json()) as { paths: AssignedPathT[] };
      setList({ s: "ready", items: body.paths });
    } catch {
      setList({ s: "error" });
    }
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const opt = options.find((o) => `${o.from}|${o.to}` === choice);
    if (!opt || status === "sending") return;
    setStatus("sending");
    try {
      const res = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ from: opt.from, to: opt.to }),
      });
      if (res.status === 201) {
        setStatus("idle");
        setChoice("");
        void load();
      } else if (res.status === 409) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        setStatus(body.error === "already_assigned" ? "duplicate" : "limit");
      } else setStatus(res.status === 429 ? "limit" : "error");
    } catch {
      setStatus("error");
    }
  }

  async function unassign(p: AssignedPathT) {
    if (!window.confirm(`Unassign ${p.from.name} to ${p.to.name}?`)) return;
    setBusyId(p.id);
    try {
      const res = await fetch(`${base}/${p.id}`, { method: "DELETE" });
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
      <form onSubmit={onSubmit} aria-label="Assign path" className="flex max-w-md flex-col gap-4">
        <FormField id="assign-path" label="Path">
          <select
            id="assign-path"
            name="path"
            value={choice}
            onChange={(e) => {
              setChoice(e.target.value);
              setStatus("idle");
            }}
            className={inputClass}
          >
            <option value="">Choose a path</option>
            {options.map((o) => (
              <option key={`${o.from}|${o.to}`} value={`${o.from}|${o.to}`}>
                {o.label}
              </option>
            ))}
          </select>
        </FormField>
        {status === "duplicate" ? (
          <p role="alert" className="text-[length:var(--text-small)] text-destructive">
            That path is already assigned.
          </p>
        ) : null}
        {status === "limit" ? (
          <p role="alert" className="text-[length:var(--text-small)] text-destructive">
            Limit reached. Unassign a path or try again later.
          </p>
        ) : null}
        {status === "error" ? (
          <p role="alert" className="text-[length:var(--text-small)] text-destructive">
            Something went wrong. Try again.
          </p>
        ) : null}
        <Button
          type="submit"
          size="lg"
          disabled={status === "sending" || choice === ""}
          className="self-start"
        >
          {status === "sending" ? "Assigning" : "Assign path"}
        </Button>
      </form>

      <section aria-labelledby="assigned-h" className="flex flex-col gap-3">
        <h2 id="assigned-h" className="text-[length:var(--text-h2)] font-semibold">
          Assigned paths
        </h2>
        {list.s === "loading" ? (
          <p role="status" className="text-muted-foreground">
            Loading paths
          </p>
        ) : list.s === "error" ? (
          <div role="alert" className="rounded-lg border border-border bg-card p-4">
            <p className="font-medium">Could not load paths</p>
            <Button variant="secondary" size="sm" className="mt-2" onClick={() => void load()}>
              Try again
            </Button>
          </div>
        ) : list.items.length === 0 ? (
          <p className="text-muted-foreground">Nothing assigned yet.</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {list.items.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 p-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {p.from.name} to {p.to.name}
                  </p>
                  {p.available ? null : (
                    <p className="text-[length:var(--text-small)] text-muted-foreground">
                      No longer available to learners
                    </p>
                  )}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busyId === p.id}
                  aria-label={`Unassign ${p.from.name} to ${p.to.name}`}
                  onClick={() => void unassign(p)}
                >
                  Unassign
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
