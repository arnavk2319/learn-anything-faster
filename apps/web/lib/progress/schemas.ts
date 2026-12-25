// Zod schemas for learner progress (T-146). One per entity; the API only ever returns ProgressRow.
import { z } from "zod";

export const ProgressStateSchema = z.enum(["opened", "done"]);
export type ProgressStateT = z.infer<typeof ProgressStateSchema>;

/** The only shape an API returns: no id, tenantId or membershipId. */
export const ProgressRowSchema = z.object({
  topicId: z.string().min(1).max(200),
  state: ProgressStateSchema,
  updatedAt: z.string(),
});
export type ProgressRowT = z.infer<typeof ProgressRowSchema>;

/** Non-strict on purpose: forged membershipId/tenantId keys are stripped and never read. */
export const SetProgressBodySchema = z.object({ state: ProgressStateSchema });

export const IMPORT_MAX_TOPICS = 500;
export const ImportBodySchema = z.object({
  topics: z
    .record(z.string().min(1).max(200), ProgressStateSchema)
    .refine((t) => Object.keys(t).length <= IMPORT_MAX_TOPICS, "too many topics"),
});
export type ImportBodyT = z.infer<typeof ImportBodySchema>;

/** Same shape as published topic ids (immutable slugs). Unknown ids are rejected against the live catalog later. */
export const TopicIdParamSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z0-9][a-z0-9._-]*$/i);
