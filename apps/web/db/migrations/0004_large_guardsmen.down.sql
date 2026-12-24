-- Human-run rollback for 0004 (T-129). Safe only while no real tenant data exists.
-- Also remove the 0004 row from drizzle.__drizzle_migrations by hand if this was applied via the migrator.
DROP TABLE IF EXISTS tenant_slugs, memberships, users, organisations CASCADE;
DROP FUNCTION IF EXISTS organisations_slug_immutable();
DROP TYPE IF EXISTS membership_status, membership_role, org_status;
