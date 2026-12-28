// Branding schemas (T-152 design 3). Error messages double as the field-level error codes of the PUT route.
import { z } from "zod";
import { hasAccentContrast } from "./contrast";
import { MAX_LOGO_URL_LENGTH, parseLogoUrl } from "./logo-url";

const HEX = /^#[0-9a-f]{6}$/;

/** Trims, validates with parseLogoUrl (the only validator) and outputs the normalised href. */
export const LogoUrlSchema = z
  .string("invalid_logo_url")
  .trim()
  .max(MAX_LOGO_URL_LENGTH, "invalid_logo_url")
  .transform((v, ctx) => {
    const r = parseLogoUrl(v);
    if (!r.ok) {
      ctx.addIssue({ code: "custom", message: "invalid_logo_url" });
      return z.NEVER;
    }
    return r.href;
  });

export const AccentColorSchema = z
  .string("invalid_accent")
  .trim()
  .toLowerCase()
  .regex(HEX, "invalid_accent")
  .refine((v) => !HEX.test(v) || hasAccentContrast(v), "low_contrast");

/** PUT replaces both fields; both keys are required and null clears. Unknown keys (tenantId, slug, name) fail. */
export const PutBrandingBodySchema = z
  .object({
    logoUrl: LogoUrlSchema.nullable(),
    accentColor: AccentColorSchema.nullable(),
  })
  .strict();

export const BrandingSchema = z.object({
  logoUrl: z.string().nullable(),
  accentColor: z.string().nullable(),
});
export type BrandingT = z.infer<typeof BrandingSchema>;

export type BrandingErrorCode =
  "invalid_body" | "invalid_logo_url" | "invalid_accent" | "low_contrast";

/** Maps a failed parse to one field-level code. Logo first, then accent, else invalid_body. */
export function brandingErrorCode(err: z.ZodError): BrandingErrorCode {
  const msgs = err.issues.map((i) => i.message);
  if (msgs.includes("invalid_logo_url")) return "invalid_logo_url";
  if (msgs.includes("invalid_accent")) return "invalid_accent";
  if (msgs.includes("low_contrast")) return "low_contrast";
  return "invalid_body";
}

/** Render-time re-validation of stored values: any failure gives null for that field (default theme, no <img>). */
export function sanitizeBranding(raw: { logoUrl?: unknown; accentColor?: unknown }): BrandingT {
  const logo = typeof raw.logoUrl === "string" ? parseLogoUrl(raw.logoUrl) : null;
  const accent = AccentColorSchema.safeParse(raw.accentColor);
  return {
    // Only the normalised href is ever returned; a stored value that is not already canonical is dropped.
    logoUrl: logo?.ok && logo.href === raw.logoUrl ? logo.href : null,
    accentColor: accent.success && accent.data === raw.accentColor ? accent.data : null,
  };
}
