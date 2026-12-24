// One Zod schema per entity plus the two request bodies (T-133 design s2).
import { z } from "zod";

export const SessionRowSchema = z.object({
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  tenantId: z.uuid(),
  membershipId: z.uuid(),
  userId: z.uuid(),
  authMethod: z.literal("email_link"),
  createdAt: z.coerce.date(),
  lastSeenAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  idleExpiresAt: z.coerce.date(),
});
export type SessionRowT = z.infer<typeof SessionRowSchema>;

export const LoginTokenRowSchema = z.object({
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  tenantId: z.uuid(),
  membershipId: z.uuid(),
  userId: z.uuid(),
  createdAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  usedAt: z.coerce.date().nullable(),
});
export type LoginTokenRowT = z.infer<typeof LoginTokenRowSchema>;

export const RequestLinkBodySchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .regex(/^[^@\s]+@[^@\s]+$/),
  })
  .strict();

export const VerifyBodySchema = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
  .strict();
