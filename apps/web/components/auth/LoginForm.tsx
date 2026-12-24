"use client";
// Email form for the emailed sign-in link (T-133). States: idle, validation, sending, sent, error.
// The copy is the same whether or not the address is registered.
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormField, inputClass } from "@/components/forms/FormField";
import { RequestLinkBodySchema } from "@/lib/identity/schemas";

type Status = "idle" | "sending" | "sent" | "error";

export function LoginForm({ slug }: { slug: string }) {
  const [status, setStatus] = useState<Status>("idle");
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | undefined>();

  if (status === "sent") {
    return (
      <div role="status" className="rounded-lg border border-border bg-card p-6">
        <p className="text-[length:var(--text-ui)] font-medium">Check your email</p>
        <p className="mt-1 text-muted-foreground">
          If that address is registered you will get a link. It works once and expires in 15
          minutes.
        </p>
      </div>
    );
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "sending") return;
    const parsed = RequestLinkBodySchema.safeParse({ email });
    if (!parsed.success) {
      setError("Enter your work email address");
      return;
    }
    setError(undefined);
    setStatus("sending");
    try {
      const res = await fetch(`/t/${slug}/auth/request`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      setStatus(res.status === 202 ? "sent" : "error");
    } catch {
      setStatus("error");
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-label="Sign in" className="flex flex-col gap-4">
      <FormField id="email" label="Work email" error={error}>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "email-error" : undefined}
          className={inputClass}
        />
      </FormField>
      {status === "error" ? (
        <p role="alert" className="text-[length:var(--text-small)] text-destructive">
          Something went wrong. Try again.
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={status === "sending"} className="self-start">
        {status === "sending" ? "Sending" : "Email me a link"}
      </Button>
    </form>
  );
}
