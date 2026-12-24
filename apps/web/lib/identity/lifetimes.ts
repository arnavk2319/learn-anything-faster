// Session and link lifetimes (ADR-0022 lean amendment A2, T-133 design s1). Tenant-shortenable values come in T-137.
export type SessionRole = "learner" | "tenant_admin";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

export const LINK_TTL_MS = 15 * MIN;
/** The idle expiry and last_seen_at move at most this often. */
export const TOUCH_INTERVAL_MS = 5 * MIN;
/** Rows removed per prune call (bounded so a sign-in never pays for a backlog). */
export const PRUNE_BATCH = 100;

export const SESSION_LIFETIMES: Record<SessionRole, { absoluteMs: number; idleMs: number }> = {
  learner: { absoluteMs: 30 * DAY, idleMs: 7 * DAY },
  tenant_admin: { absoluteMs: 7 * DAY, idleMs: 1 * DAY },
};

/** Send limits per hour (existing rate_limits table, fixed windows). */
export const LINK_LIMIT_WINDOW_MS = 60 * MIN;
export const LINK_LIMIT_PER_EMAIL = 5;
export const LINK_LIMIT_PER_IP = 20;
export const VERIFY_LIMIT_PER_IP = 30;
