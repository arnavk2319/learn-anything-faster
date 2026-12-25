// One Zod schema per entity plus the request bodies (T-134 design s2). The token hash is never exposed.
import { z } from "zod";

export const InvitationRowSchema = z.object({
  id: z.uuid(),
  tenantId: z.uuid(),
  email: z.string(),
  role: z.enum(["learner", "tenant_admin"]),
  invitedBy: z.uuid(),
  tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt: z.coerce.date(),
  usedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
});
export type InvitationRowT = z.infer<typeof InvitationRowSchema>;

export const CreateInviteBodySchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .max(254)
      .regex(/^[^@\s]+@[^@\s]+$/),
    role: z.enum(["learner", "tenant_admin"]).default("learner"),
  })
  .strict();

export const AcceptInviteBodySchema = z
  .object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
  .strict();

/** What the admin list returns: no hash, no token, no inviter. */
export const InvitationListItemSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: z.enum(["learner", "tenant_admin"]),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  state: z.enum(["pending", "expired"]),
});
export type InvitationListItem = z.infer<typeof InvitationListItemSchema>;

export const InvitationIdSchema = z.uuid();
