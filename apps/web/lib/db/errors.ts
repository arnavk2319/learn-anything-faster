// Tenant DB errors. None embeds SQL, tenant ids, role passwords or connection strings.
export class TenantDbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class TenantIdInvalidError extends TenantDbError {
  constructor() {
    super("tenant id is not a valid uuid");
  }
}
/** An insert carried a tenant key different from the transaction's tenant. */
export class TenantMismatchError extends TenantDbError {
  constructor() {
    super("row tenant key does not match the active tenant");
  }
}
/** The runtime role can bypass RLS, is a superuser, or owns tenant tables (startup check). */
export class TenantRoleError extends TenantDbError {}
/** Missing or ambiguous DB environment configuration. Names the variable only. */
export class TenantConfigError extends TenantDbError {}
