// Invitation constants (T-134 design s1). Expiry is a human-confirmed setting (ticket Setup); change it here only.
const HOUR = 60 * 60 * 1000;

export const INVITE_TTL_MS = 7 * 24 * HOUR;
export const INVITE_TTL_DAYS = 7;
/** Unused, unexpired invitations per tenant. */
export const PENDING_CAP = 200;
export const PRUNE_BATCH = 100;
export const PRUNE_AFTER_MS = 30 * 24 * HOUR;

export const HOUR_MS = HOUR;
export const DAY_MS = 24 * HOUR;
export const CREATE_LIMIT_PER_ADMIN_HOUR = 30;
export const CREATE_LIMIT_PER_TENANT_DAY = 200;
export const CREATE_LIMIT_PER_EMAIL_HOUR = 3;
export const ACCEPT_LIMIT_PER_IP_HOUR = 30;
export const LIST_LIMIT = 200;
