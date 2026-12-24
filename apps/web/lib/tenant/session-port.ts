// Session seam. The real provider lands in T-133; T-130 ships a stub so resolution is testable now.
import type { TenantId } from "../db";

/** Memberships snapshot for the signed-in user. Never carries an email. */
export interface SessionPort {
  userId: string;
  tenantIds: readonly TenantId[];
}

export interface SessionProvider {
  get(req: Request): Promise<SessionPort | null>;
}

/** Returns null (no session) unless a test injects a value. */
export function stubSessionProvider(session: SessionPort | null = null): SessionProvider {
  return { get: async () => session };
}

/** What the real provider (T-133) returns. `SessionPort` is unchanged so T-130 code keeps compiling. */
export type AuthedSession = SessionPort & {
  sessionTenantId: TenantId;
  membershipId: string;
  role: "learner" | "tenant_admin";
};
