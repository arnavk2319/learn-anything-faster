import { z } from "zod";

export const MemberIdSchema = z.uuid();
export const MemberStateResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(["active", "deactivated"]),
});
export type MemberStateResponseT = z.infer<typeof MemberStateResponseSchema>;
