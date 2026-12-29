"use client";
// Branding settings (T-152 design 7): logo URL with live preview, accent with contrast ratio and a host warning.
// The client check is a convenience; the server re-validates everything. The URL is never fetched by our server.
// States: idle, invalid (field errors), saving, saved, error.
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { FormField, inputClass } from "@/components/forms/FormField";
import { MIN_ACCENT_CONTRAST, accentContrast, formatContrast } from "@/lib/tenant/contrast";
import { parseLogoUrl } from "@/lib/tenant/logo-url";

type Status = "idle" | "saving" | "saved" | "error";
const HEX = /^#[0-9a-f]{6}$/;
const LOGO_ERROR = "Use a public https address on a normal domain.";

export function BrandingForm({
  slug,
  initialLogoUrl,
  initialAccent,
  orgName,
}: {
  slug: string;
  initialLogoUrl: string | null;
  initialAccent: string | null;
  orgName: string;
}) {
  const router = useRouter();
  const [logo, setLogo] = useState(initialLogoUrl ?? "");
  const [accent, setAccent] = useState(initialAccent ?? "");
  const [status, setStatus] = useState<Status>("idle");
  const [serverError, setServerError] = useState<string | undefined>();

  const logoTrim = logo.trim();
  const logoParsed = logoTrim ? parseLogoUrl(logoTrim) : null;
  const logoError = logoParsed && !logoParsed.ok ? LOGO_ERROR : undefined;
  const accentNorm = accent.trim().toLowerCase();
  const accentValid = HEX.test(accentNorm);
  const ratio = accentValid ? accentContrast(accentNorm) : null;
  const lowContrast = ratio !== null && ratio < MIN_ACCENT_CONTRAST;
  const accentError =
    accentNorm && !accentValid
      ? "Enter a six-digit colour such as the one the picker gives."
      : lowContrast
        ? `Too light: contrast is ${formatContrast(ratio)}:1, at least ${MIN_ACCENT_CONTRAST}:1 is needed.`
        : undefined;
  const blocked = Boolean(logoError || accentError);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (blocked || status === "saving") return;
    setStatus("saving");
    setServerError(undefined);
    try {
      const res = await fetch(`/t/${slug}/api/branding`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          logoUrl: logoTrim ? logoTrim : null,
          accentColor: accentNorm ? accentNorm : null,
        }),
      });
      if (res.ok) {
        setStatus("saved");
        router.refresh();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      setServerError(
        body.error === "invalid_logo_url"
          ? LOGO_ERROR
          : body.error === "low_contrast" || body.error === "invalid_accent"
            ? "That accent colour is not accepted. Pick a darker colour."
            : undefined,
      );
      setStatus("error");
    } catch {
      setStatus("error");
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="Branding"
      className="flex max-w-md flex-col gap-5"
    >
      <FormField id="brand-logo" label="Logo address" error={logoError ?? serverError}>
        <input
          id="brand-logo"
          name="logoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          placeholder="https://cdn.yourcompany.com/logo.png"
          value={logo}
          onChange={(e) => {
            setLogo(e.target.value);
            setStatus("idle");
          }}
          aria-invalid={logoError ? true : undefined}
          aria-describedby={logoError ? "brand-logo-error brand-logo-hint" : "brand-logo-hint"}
          className={inputClass}
        />
        <p id="brand-logo-hint" className="text-[length:var(--text-small)] text-muted-foreground">
          The host of your logo sees every visitor&apos;s IP address. Use a host you control. Leave
          empty for no logo.
        </p>
      </FormField>
      {logoParsed?.ok ? (
        <div className="flex items-center gap-3 rounded-md border border-border bg-card p-3">
          <span className="text-[length:var(--text-small)] text-muted-foreground">Preview</span>
          <img
            src={logoParsed.href}
            alt={`${orgName} logo preview`}
            height={32}
            referrerPolicy="no-referrer"
            className="h-8 w-auto max-w-48 object-contain"
          />
        </div>
      ) : null}

      <FormField id="brand-accent" label="Accent colour" error={accentError}>
        <div className="flex items-center gap-3">
          <input
            id="brand-accent"
            name="accentColor"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="Default"
            value={accent}
            onChange={(e) => {
              setAccent(e.target.value);
              setStatus("idle");
            }}
            aria-invalid={accentError ? true : undefined}
            aria-describedby={accentError ? "brand-accent-error" : undefined}
            className={`${inputClass} w-40`}
          />
          <span
            data-testid="accent-swatch"
            data-state={accentValid ? "set" : "empty"}
            className={`relative inline-flex h-(--hit-min) w-(--hit-min) rounded-md border border-input ${accentValid ? "bg-card" : "bg-[repeating-linear-gradient(135deg,var(--border)_0_4px,var(--card)_4px_8px)]"}`}
          >
            {/* A native colour input cannot be empty and paints black, so with no accent it stays clickable but invisible
                over the striped empty state. */}
            <input
              type="color"
              aria-label="Pick accent colour"
              value={accentValid ? accentNorm : "#000000"}
              onChange={(e) => {
                setAccent(e.target.value);
                setStatus("idle");
              }}
              className={`absolute inset-0 h-full w-full cursor-pointer rounded-md p-1 ${accentValid ? "" : "opacity-0"}`}
            />
          </span>
        </div>
      </FormField>
      {ratio !== null && !lowContrast ? (
        <p role="status" className="text-[length:var(--text-small)] text-muted-foreground">
          Contrast on white: {formatContrast(ratio)}:1. Good.
        </p>
      ) : null}

      {status === "saved" ? (
        <p role="status" className="text-[length:var(--text-small)] text-muted-foreground">
          Saved.
        </p>
      ) : null}
      {status === "error" && !serverError ? (
        <p role="alert" className="text-[length:var(--text-small)] text-destructive">
          Something went wrong. Try again.
        </p>
      ) : null}
      <Button
        type="submit"
        size="lg"
        disabled={blocked || status === "saving"}
        className="self-start"
      >
        {status === "saving" ? "Saving" : "Save branding"}
      </Button>
    </form>
  );
}
