// Every table with its isolation class and expected runtime grants (T-129, T-132; consumed by T-131).
// "global" = shared content, "tenant" = RLS by tenant key, "identity" = no tenant_id, accessed only through the
// identity module. `runtime` is the exact DML set the laf_runtime role holds (tests/isolation/grants.test.ts).
export type TableClass = "global" | "tenant" | "identity";
export type Privilege = "select" | "insert" | "update" | "delete";
export interface TableEntry {
  class: TableClass;
  /** One line: why the table has this class. Mandatory (registry test fails on blank). */
  reason: string;
  /** Expected table-level runtime grants. TRUNCATE, REFERENCES and TRIGGER are never granted. */
  runtime: readonly Privilege[];
  /** Column-level grants held instead of a table-level one (resources: link-check cron only). */
  runtimeColumns?: { update: readonly string[] };
  /** Column the tenant policy keys on. "id" only for organisations (the tenant root). */
  tenantKey?: "tenant_id" | "id";
}

const RW: readonly Privilege[] = ["select", "insert", "update", "delete"];

export const TABLE_REGISTRY: Record<string, TableEntry> = {
  roles: {
    class: "global",
    reason: "curated catalog, seeded by the owner role, never written at runtime",
    runtime: ["select"],
  },
  topics: {
    class: "global",
    reason: "curated catalog, seeded by the owner role, never written at runtime",
    runtime: ["select"],
  },
  topic_edges: {
    class: "global",
    reason: "curated catalog, seeded by the owner role, never written at runtime",
    runtime: ["select"],
  },
  role_topics: {
    class: "global",
    reason: "curated catalog, seeded by the owner role, never written at runtime",
    runtime: ["select"],
  },
  resources: {
    class: "global",
    reason: "curated catalog; only the link-check cron mutates status and last_checked_at",
    runtime: ["select"],
    runtimeColumns: { update: ["status", "last_checked_at"] },
  },
  transition_requests: {
    class: "global",
    reason: "anonymous v1 form, no tenant owner, insert-only",
    runtime: ["select", "insert"],
  },
  resource_suggestions: {
    class: "global",
    reason: "anonymous v1 form, no tenant owner, insert-only",
    runtime: ["select", "insert"],
  },
  rate_limits: {
    class: "global",
    reason: "per-key counters for anonymous endpoints; upsert plus pruning delete",
    runtime: RW,
  },
  learn_feedback: {
    class: "global",
    reason: "anonymous Learn ratings; upsert plus retention delete and note update",
    runtime: RW,
  },
  organisations: {
    class: "tenant",
    reason:
      "the tenant root; RLS keyed on its own id (T-129); runtime UPDATE is column-limited to branding and status (T-152)",
    runtime: ["select", "insert", "delete"],
    runtimeColumns: { update: ["logo_url", "accent_color", "status"] },
    tenantKey: "id",
  },
  memberships: {
    class: "tenant",
    reason: "tenant-owned membership rows; RLS keyed on tenant_id (T-129)",
    runtime: RW,
    tenantKey: "tenant_id",
  },
  progress: {
    class: "tenant",
    reason:
      "per-membership learner progress; RLS keyed on tenant_id, composite FK to memberships (T-146)",
    runtime: RW,
    tenantKey: "tenant_id",
  },
  invitations: {
    class: "tenant",
    reason:
      "tenant-owned single-use invitation tokens (sha256 only); RLS keyed on tenant_id, accept URL carries the slug (T-134)",
    runtime: RW,
    tenantKey: "tenant_id",
  },
  path_assignments: {
    class: "tenant",
    reason:
      "tenant-owned company path assignments; RLS keyed on tenant_id, composite FK to memberships (T-147)",
    runtime: RW,
    tenantKey: "tenant_id",
  },
  users: {
    class: "identity",
    reason:
      "no tenant_id by design; only the identity module touches it (T-129; grants not tightened, T-133)",
    runtime: RW,
  },
  tenant_slugs: {
    class: "identity",
    reason:
      "slug to tenant lookup before a tenant is known; identity module only (T-129; grants not tightened, T-133)",
    runtime: RW,
  },
  sessions: {
    class: "identity",
    reason:
      "read from the cookie before a tenant is known; carries tenant_id with a composite FK to memberships (T-133)",
    runtime: RW,
  },
  login_tokens: {
    class: "identity",
    reason:
      "single-use sign-in links, redeemed before a tenant context exists; composite FK to memberships (T-133)",
    runtime: RW,
  },
};
