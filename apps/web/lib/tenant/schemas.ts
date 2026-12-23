import { z } from "zod";
import { RESERVED_SLUGS } from "./reserved-slugs";

// One Zod schema per entity (T-129). Hand-written; no drizzle-zod.
export const membershipRole = z.enum(["learner", "tenant_admin"]);
export const membershipStatus = z.enum(["invited", "active", "deactivated"]);
export const orgStatus = z.enum(["active", "suspended"]);

export const tenantSlug = z
  .string()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)
  .refine((s) => !s.includes("--"), "no double hyphen")
  .refine((s) => !RESERVED_SLUGS.has(s), "reserved slug");

export const organisationSchema = z.object({
  id: z.string().uuid(),
  slug: tenantSlug,
  name: z.string().trim().min(1).max(200),
  status: orgStatus,
  createdAt: z.date(),
  deletedAt: z.date().nullable(),
});

export const userSchema = z.object({
  id: z.string().uuid(),
  email: z
    .string()
    .email()
    .refine((e) => e === e.toLowerCase(), "email must be lowercase"),
  createdAt: z.date(),
});

export const membershipSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().uuid(),
    userId: z.string().uuid(),
    role: membershipRole,
    status: membershipStatus,
    deactivatedAt: z.date().nullable(),
    createdAt: z.date(),
  })
  .refine((m) => (m.status === "deactivated") === (m.deactivatedAt !== null), {
    message: "deactivatedAt is set exactly when status is deactivated",
  });

export const tenantSlugRowSchema = z.object({
  slug: tenantSlug,
  tenantId: z.string().uuid(),
  createdAt: z.date(),
});
