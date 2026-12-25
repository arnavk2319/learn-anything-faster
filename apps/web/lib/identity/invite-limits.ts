// Seat and plan limit hook (T-134 design s8). A no-op until the entitlements module (T-140) replaces the default.
export type InviteAllowed = { ok: true } | { ok: false; reason: "seat_limit" };

export type CheckInviteAllowed = (i: {
  tenantId: string;
  pendingCount: number;
}) => Promise<InviteAllowed>;

export const checkInviteAllowed: CheckInviteAllowed = async () => ({ ok: true });
