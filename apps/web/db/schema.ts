// Contract stub (T-004, ADR-0007). Table definitions and inferred types only.
// No queries, no connection code. Topic/role ids are immutable slugs: no ON UPDATE CASCADE anywhere.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const roleStatus = pgEnum("role_status", ["live", "coming_soon"]);
export const roleTopicKind = pgEnum("role_topic_kind", ["requires", "covers"]);
export const resourceType = pgEnum("resource_type", [
  "youtube",
  "coursera",
  "course",
  "book",
  "docs",
  "blog",
  "article",
]);
export const resourceStatus = pgEnum("resource_status", ["proposed", "approved", "dead"]);
export const requestKind = pgEnum("request_kind", ["request", "notify"]);

export const roles = pgTable("roles", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  status: roleStatus("status").notNull(),
});

export const topics = pgTable(
  "topics",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    area: text("area").notNull(),
    why: text("why").notNull(),
    estHours: integer("est_hours").notNull(),
  },
  (t) => [check("topics_est_hours_positive", sql`${t.estHours} > 0`)],
);

export const topicEdges = pgTable(
  "topic_edges",
  {
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
    prerequisiteId: text("prerequisite_id")
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.topicId, t.prerequisiteId] }),
    check("topic_edges_no_self", sql`${t.topicId} <> ${t.prerequisiteId}`),
    index("topic_edges_prerequisite_idx").on(t.prerequisiteId, t.topicId),
  ],
);

export const roleTopics = pgTable(
  "role_topics",
  {
    roleId: text("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "cascade" }),
    kind: roleTopicKind("kind").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.roleId, t.topicId, t.kind] }),
    index("role_topics_role_kind_idx").on(t.roleId, t.kind),
  ],
);

export const resources = pgTable(
  "resources",
  {
    id: text("id").primaryKey(),
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "restrict" }),
    type: resourceType("type").notNull(),
    title: text("title").notNull(),
    url: text("url").notNull(),
    isFree: boolean("is_free").notNull(),
    status: resourceStatus("status").notNull().default("proposed"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    sourceNote: text("source_note"),
  },
  (t) => [
    index("resources_topic_status_idx").on(t.topicId, t.status),
    unique("resources_topic_url_uniq").on(t.topicId, t.url),
  ],
);

// Only table with PII (email). Never selected by any API.
export const transitionRequests = pgTable(
  "transition_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fromRole: text("from_role")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    toRole: text("to_role")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    email: text("email").notNull(), // stored lowercased + trimmed (check below)
    kind: requestKind("kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("transition_requests_uniq").on(t.fromRole, t.toRole, t.email, t.kind),
    check("transition_requests_email_norm", sql`${t.email} = lower(btrim(${t.email}))`),
  ],
);

export const resourceSuggestions = pgTable(
  "resource_suggestions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "restrict" }),
    url: text("url").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("resource_suggestions_topic_idx").on(t.topicId),
    unique("resource_suggestions_topic_url_uniq").on(t.topicId, t.url),
  ],
);

/** Fixed-window counters for the shared form rate limiter (ADR-0014). `key` is a hex sha256, never a raw IP. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limits_window_idx").on(t.windowStart),
    check("rate_limits_count_positive", sql`${t.count} >= 1`),
  ],
);

/**
 * Anonymous Learn feedback (ADR-0017): one row per browser per target. `client_hash` is the sha256 of a random
 * browser UUID, never an IP, email or user agent. `target_kind` has no CHECK: Zod is the gate. `note` is free text
 * (PII risk): never selected by any API, nulled after 180 days.
 */
export const learnFeedback = pgTable(
  "learn_feedback",
  {
    trackId: text("track_id").notNull(),
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    clientHash: text("client_hash").notNull(),
    rating: smallint("rating").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({
      name: "learn_feedback_pk",
      columns: [t.trackId, t.targetKind, t.targetId, t.clientHash],
    }),
    index("learn_feedback_note_idx")
      .on(t.updatedAt)
      .where(sql`${t.note} IS NOT NULL`),
    check("learn_feedback_rating_range", sql`${t.rating} BETWEEN 1 AND 5`),
    check("learn_feedback_note_len", sql`${t.note} IS NULL OR char_length(${t.note}) <= 280`),
    check("learn_feedback_client_hash_hex", sql`${t.clientHash} ~ '^[0-9a-f]{64}$'`),
  ],
);

// ---- B2B tenant model (T-129, ADR-0021/0022/0023 lean v1). Slug CHECKs, the immutable-slug trigger, RLS and
// guarded grants are hand-written SQL appended to the generated migration (Drizzle does not emit them).
export const orgStatus = pgEnum("org_status", ["active", "suspended"]);
export const membershipRole = pgEnum("membership_role", ["learner", "tenant_admin"]);
export const membershipStatus = pgEnum("membership_status", ["invited", "active", "deactivated"]);

/** Tenant root (class tenant, RLS key = id). Slug is globally unique forever and immutable. */
export const organisations = pgTable(
  "organisations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    status: orgStatus("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** T-152 branding. Null = no logo. Shape backstop only; the host rules live in lib/tenant/logo-url.ts. */
    logoUrl: text("logo_url"),
    /** T-152 branding. Null = default theme. `#rrggbb` lowercase; the contrast rule is app-level. */
    accentColor: text("accent_color"),
  },
  (t) => [
    unique("organisations_slug_key").on(t.slug),
    check("organisations_name_len", sql`length(btrim(${t.name})) between 1 and 200`),
    check(
      "organisations_logo_url_shape",
      sql`${t.logoUrl} IS NULL OR (length(${t.logoUrl}) <= 500 AND ${t.logoUrl} ~ '^https://[^\s"<>]+$')`,
    ),
    check(
      "organisations_accent_shape",
      sql`${t.accentColor} IS NULL OR ${t.accentColor} ~ '^#[0-9a-f]{6}$'`,
    ),
  ],
);

/** Identity plane (class identity): no tenant_id, no RLS. Lowercased email. */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("users_email_key").on(t.email),
    check("users_email_lower", sql`${t.email} = lower(${t.email})`),
    check("users_email_shape", sql`${t.email} ~ '^[^@\\s]+@[^@\\s]+$'`),
  ],
);

/** Tenant class. One membership per (tenant, user); one role per membership. */
export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: membershipRole("role").notNull().default("learner"),
    status: membershipStatus("status").notNull().default("invited"),
    deactivatedAt: timestamp("deactivated_at", { withTimezone: true }),
    /** Set once by the one-time browser progress import (T-146); null = not imported yet. */
    progressImportedAt: timestamp("progress_imported_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("memberships_tenant_id_id_key").on(t.tenantId, t.id),
    unique("memberships_tenant_user_key").on(t.tenantId, t.userId),
    index("memberships_user_idx").on(t.userId),
    check(
      "memberships_deactivated_consistent",
      sql`(${t.status} = 'deactivated') = (${t.deactivatedAt} IS NOT NULL)`,
    ),
  ],
);

export const progressState = pgEnum("progress_state", ["opened", "done"]);

/** Tenant class (T-146). One row per (membership, topic). Own-rows filtering is done by the API, RLS separates companies. */
export const progress = pgTable(
  "progress",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    // Single-column FK: the T-131 row generator only detects these. The composite FK below is the real guard.
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "cascade" }),
    // Topic ids never change and are never deleted: no ON UPDATE CASCADE.
    topicId: text("topic_id")
      .notNull()
      .references(() => topics.id, { onDelete: "restrict" }),
    state: progressState("state").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("progress_membership_topic_key").on(t.membershipId, t.topicId),
    foreignKey({
      name: "progress_membership_tenant_fk",
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("cascade"),
    index("progress_tenant_topic_idx").on(t.tenantId, t.topicId),
  ],
);

/**
 * Tenant class (T-134). One open (unused) invitation per (tenant, email); a resend replaces it in one upsert.
 * Only the sha256 of the emailed token is stored. Used rows are kept as history.
 */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "restrict" }),
    email: text("email").notNull(),
    role: membershipRole("role").notNull().default("learner"),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("invitations_token_hash_key").on(t.tokenHash),
    uniqueIndex("invitations_open_per_email_idx")
      .on(t.tenantId, t.email)
      .where(sql`${t.usedAt} IS NULL`),
    index("invitations_tenant_created_idx").on(t.tenantId, t.createdAt),
    index("invitations_expires_idx").on(t.expiresAt),
    check("invitations_email_lower", sql`${t.email} = lower(${t.email})`),
    check(
      "invitations_email_shape",
      sql`${t.email} ~ '^[^@\\s]+@[^@\\s]+$' and length(${t.email}) <= 254`,
    ),
    check("invitations_token_hash_hex", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("invitations_expiry_after_create", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

/**
 * Tenant class (T-147). One row per (company, from role, to role): whole-company path assignment.
 * The roadmap stays a query; only the endpoint pair is stored. Curation is checked by the app (data can change).
 */
export const pathAssignments = pgTable(
  "path_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").notNull(),
    fromRole: text("from_role")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    toRole: text("to_role")
      .notNull()
      .references(() => roles.id, { onDelete: "restrict" }),
    // Single-column FK so the T-131 row generator detects it; the composite FK below is the real guard.
    assignedByMembershipId: uuid("assigned_by_membership_id")
      .notNull()
      .references(() => memberships.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("path_assignments_tenant_pair_key").on(t.tenantId, t.fromRole, t.toRole),
    foreignKey({
      name: "path_assignments_tenant_fk",
      columns: [t.tenantId],
      foreignColumns: [organisations.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "path_assignments_assigned_by_fk",
      columns: [t.tenantId, t.assignedByMembershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("restrict"),
    check("path_assignments_distinct_roles", sql`${t.fromRole} <> ${t.toRole}`),
  ],
);

/** Identity class, no RLS: resolves /t/<slug> to a tenant before any tenant is set. Written by provisioning only. */
export const tenantSlugs = pgTable(
  "tenant_slugs",
  {
    slug: text("slug").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("tenant_slugs_tenant_id_key").on(t.tenantId)],
);

/**
 * Identity class, no RLS (T-133): read from the cookie before any tenant is known. Safety comes from the composite
 * FK to memberships (a row can never name another tenant's membership) and the tenant check in lib/identity.
 * Only the sha256 of the cookie token is stored.
 */
export const sessions = pgTable(
  "sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    authMethod: text("auth_method").notNull().default("email_link"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    foreignKey({
      name: "sessions_membership_fk",
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("cascade"),
    index("sessions_membership_idx").on(t.membershipId),
    index("sessions_user_idx").on(t.userId),
    index("sessions_expires_idx").on(t.expiresAt),
    index("sessions_idle_expires_idx").on(t.idleExpiresAt),
    check("sessions_token_hash_hex", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("sessions_auth_method", sql`${t.authMethod} in ('email_link')`),
    check(
      "sessions_expiry_order",
      sql`${t.expiresAt} > ${t.createdAt} and ${t.idleExpiresAt} <= ${t.expiresAt}`,
    ),
  ],
);

/** Identity class, no RLS (T-133): single-use emailed sign-in links. Only the sha256 of the token is stored. */
export const loginTokens = pgTable(
  "login_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    membershipId: uuid("membership_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: "login_tokens_membership_fk",
      columns: [t.tenantId, t.membershipId],
      foreignColumns: [memberships.tenantId, memberships.id],
    }).onDelete("cascade"),
    index("login_tokens_membership_idx").on(t.membershipId),
    index("login_tokens_expires_idx").on(t.expiresAt),
    check("login_tokens_token_hash_hex", sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("login_tokens_expiry_after_create", sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);

export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;
export type Topic = typeof topics.$inferSelect;
export type NewTopic = typeof topics.$inferInsert;
export type TopicEdge = typeof topicEdges.$inferSelect;
export type NewTopicEdge = typeof topicEdges.$inferInsert;
export type RoleTopic = typeof roleTopics.$inferSelect;
export type NewRoleTopic = typeof roleTopics.$inferInsert;
export type Resource = typeof resources.$inferSelect;
export type NewResource = typeof resources.$inferInsert;
export type TransitionRequest = typeof transitionRequests.$inferSelect;
export type NewTransitionRequest = typeof transitionRequests.$inferInsert;
export type LearnFeedback = typeof learnFeedback.$inferSelect;
export type ResourceSuggestion = typeof resourceSuggestions.$inferSelect;
export type NewResourceSuggestion = typeof resourceSuggestions.$inferInsert;
export type RateLimit = typeof rateLimits.$inferSelect;
export type NewRateLimit = typeof rateLimits.$inferInsert;
export type Organisation = typeof organisations.$inferSelect;
export type NewOrganisation = typeof organisations.$inferInsert;
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Membership = typeof memberships.$inferSelect;
export type NewMembership = typeof memberships.$inferInsert;
export type DbProgress = typeof progress.$inferSelect;
export type NewDbProgress = typeof progress.$inferInsert;
export type DbPathAssignment = typeof pathAssignments.$inferSelect;
export type DbInvitation = typeof invitations.$inferSelect;
export type NewDbInvitation = typeof invitations.$inferInsert;
export type TenantSlug = typeof tenantSlugs.$inferSelect;
export type NewTenantSlug = typeof tenantSlugs.$inferInsert;
export type SessionRow = typeof sessions.$inferSelect;
export type NewSessionRow = typeof sessions.$inferInsert;
export type LoginTokenRow = typeof loginTokens.$inferSelect;
export type NewLoginTokenRow = typeof loginTokens.$inferInsert;
