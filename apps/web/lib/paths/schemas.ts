// Zod schemas for company path assignment (T-147). One per entity; the API only ever returns AssignedPath.
import { z } from "zod";
import { isCuratedPair } from "../roadmap/service";

/** Same slug rule as the catalog's immutable role ids. */
export const RoleIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9-]+$/);

/** Non-strict on purpose: forged tenantId/assignedBy keys are stripped and never read. */
export const AssignPathBodySchema = z
  .object({ from: RoleIdSchema, to: RoleIdSchema })
  .refine((v) => v.from !== v.to, "same_role");
export type AssignPathBodyT = z.infer<typeof AssignPathBodySchema>;

export const AssignedPathSchema = z.object({
  id: z.string().uuid(),
  from: z.object({ id: z.string(), name: z.string() }),
  to: z.object({ id: z.string(), name: z.string() }),
  assignedAt: z.string(),
  /** False once the pair stops being curated: kept for admins, hidden from learners. */
  available: z.boolean(),
});
export type AssignedPathT = z.infer<typeof AssignedPathSchema>;

export const AssignedPathsResponseSchema = z.object({ paths: z.array(AssignedPathSchema) });
export type AssignedPathsResponseT = z.infer<typeof AssignedPathsResponseSchema>;

export const AssignmentIdSchema = z.string().uuid();

interface RoleFacts {
  id: string;
  status: string;
}

/** Pure wrapper over the single curated-pair rule. Unknown role (undefined) is not assignable. */
export function checkAssignable(
  from: RoleFacts | undefined,
  to: RoleFacts | undefined,
  targetRequiresCount: number,
): boolean {
  return !!from && !!to && isCuratedPair(from, to, targetRequiresCount);
}
