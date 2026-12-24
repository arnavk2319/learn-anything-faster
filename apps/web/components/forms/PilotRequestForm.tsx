"use client";
// Request-a-pilot form (T-150). Posts JSON to /api/pilot-request. States: idle, validation, sending, success,
// rate limited, error. Validation uses the same Zod schema as the server. Never shows the email back.
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  HONEYPOT_FIELD,
  NOTE_MAX,
  OTHER_TRANSITION,
  pilotRequestSchema,
  type PilotTransitionOption,
} from "@/lib/forms/pilot";
import { FormField, inputClass } from "./FormField";

type Status = "idle" | "sending" | "success" | "rate_limited" | "error";

export function PilotRequestForm({ options }: { options: PilotTransitionOption[] }) {
  const [status, setStatus] = useState<Status>("idle");
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Controlled so a failed submit keeps what the user typed.
  const [v, setV] = useState({ email: "", company: "", transition: "", note: "", website: "" });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((p) => ({ ...p, [k]: e.target.value }));

  if (status === "success") {
    return (
      <div role="status" className="rounded-lg border border-border bg-card p-6">
        <p className="text-[length:var(--text-ui)] font-medium">Request sent</p>
        <p className="mt-1 text-muted-foreground">
          Thanks. We read every request and reply by email.
        </p>
      </div>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "sending") return;
    const parsed = pilotRequestSchema(options.map((o) => o.value)).safeParse(v);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0] ?? "form")] ??= i.message;
      setErrors(fe);
      setStatus("idle");
      return;
    }
    setErrors({});
    setStatus("sending");
    try {
      const res = await fetch("/api/pilot-request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(v),
      });
      if (res.ok) setStatus("success");
      else if (res.status === 429) setStatus("rate_limited");
      else if (res.status === 400) {
        const body = (await res.json().catch(() => ({}))) as {
          fieldErrors?: Record<string, string>;
        };
        setErrors(body.fieldErrors ?? {});
        setStatus("idle");
      } else setStatus("error");
    } catch {
      setStatus("error");
    }
  }

  const invalid = (k: string) => (errors[k] ? true : undefined);
  const describedBy = (k: string) => (errors[k] ? `${k}-error` : undefined);
  const sending = status === "sending";
  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Request a pilot"
      className="flex flex-col gap-4"
    >
      <FormField id="email" label="Work email" error={errors.email}>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          value={v.email}
          onChange={set("email")}
          aria-invalid={invalid("email")}
          aria-describedby={describedBy("email")}
          className={inputClass}
        />
      </FormField>
      <FormField id="company" label="Company name" error={errors.company}>
        <input
          id="company"
          name="company"
          type="text"
          autoComplete="organization"
          value={v.company}
          onChange={set("company")}
          aria-invalid={invalid("company")}
          aria-describedby={describedBy("company")}
          className={inputClass}
        />
      </FormField>
      <FormField id="transition" label="Move you want to train for" error={errors.transition}>
        <select
          id="transition"
          name="transition"
          value={v.transition}
          onChange={set("transition")}
          aria-invalid={invalid("transition")}
          aria-describedby={describedBy("transition")}
          className={inputClass}
        >
          <option value="">Pick a move</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
          <option value={OTHER_TRANSITION}>Other</option>
        </select>
      </FormField>
      <FormField id="note" label="Note (optional)" error={errors.note}>
        <textarea
          id="note"
          name="note"
          rows={4}
          maxLength={NOTE_MAX + 100}
          value={v.note}
          onChange={set("note")}
          aria-invalid={invalid("note")}
          aria-describedby={describedBy("note")}
          className={`${inputClass} py-2`}
        />
      </FormField>
      {/* Honeypot: off-screen, out of the tab order and hidden from assistive tech. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor={HONEYPOT_FIELD}>Leave this field empty</label>
        <input
          id={HONEYPOT_FIELD}
          name={HONEYPOT_FIELD}
          type="text"
          tabIndex={-1}
          autoComplete="off"
          value={v.website}
          onChange={set("website")}
        />
      </div>
      {status === "rate_limited" ? (
        <p role="alert" className="text-[length:var(--text-small)] text-destructive">
          Too many requests. Try again in a few minutes.
        </p>
      ) : null}
      {status === "error" ? (
        <p role="alert" className="text-[length:var(--text-small)] text-destructive">
          Something went wrong. Try again.
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={sending} className="self-start">
        {sending ? "Sending" : "Request a pilot"}
      </Button>
    </form>
  );
}
