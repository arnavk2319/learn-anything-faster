// Every table with its isolation class (T-129; consumed by T-131). "global" = shared content, "tenant" = RLS by
// tenant key, "identity" = no tenant_id, accessed only through the identity module.
export type TableClass = "global" | "tenant" | "identity";
export interface TableEntry {
  class: TableClass;
  /** Column the tenant policy keys on. "id" only for organisations (the tenant root). */
  tenantKey?: "tenant_id" | "id";
}

export const TABLE_REGISTRY: Record<string, TableEntry> = {
  // existing tables: global per ADR-0021 s5 (T-132 revisits)
  roles: { class: "global" },
  topics: { class: "global" },
  topic_edges: { class: "global" },
  role_topics: { class: "global" },
  resources: { class: "global" },
  transition_requests: { class: "global" },
  resource_suggestions: { class: "global" },
  rate_limits: { class: "global" },
  learn_feedback: { class: "global" },
  // T-129
  organisations: { class: "tenant", tenantKey: "id" },
  memberships: { class: "tenant", tenantKey: "tenant_id" },
  users: { class: "identity" },
  tenant_slugs: { class: "identity" },
  // T-133: identity class despite carrying tenant_id (read before a tenant is known; composite FK keeps them honest)
  sessions: { class: "identity" },
  login_tokens: { class: "identity" },
};
