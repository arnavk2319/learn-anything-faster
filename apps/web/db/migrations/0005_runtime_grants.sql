-- T-132: least-privilege grants for the laf_runtime role, per table class (ADR-0021 s3/s5).
-- Guarded and idempotent: a no-op where laf_runtime does not exist (CI scratch DBs, fresh dev DBs, mvp).
-- Run by hand on Neon production with the owner role (direct string) AFTER the role exists (T-130 s7).
-- Unqualified table names: they resolve through the connection's search_path (the owner's public schema in prod).
-- Caveat: ALTER DEFAULT PRIVILEGES from T-130 grants DML on FUTURE tables; a later migration adding a global table
-- must carry its own REVOKE (tests/isolation/grants.test.ts fails otherwise).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    RAISE NOTICE 'laf_runtime absent: grants skipped';
    RETURN;
  END IF;
  -- catalog: read-only (the REVOKE precedes the column GRANT so the table-level UPDATE is gone first)
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON roles, topics, topic_edges, role_topics, resources FROM laf_runtime;
  GRANT SELECT ON roles, topics, topic_edges, role_topics, resources TO laf_runtime;
  GRANT UPDATE (status, last_checked_at) ON resources TO laf_runtime; -- link-check cron only
  -- anonymous insert-only forms
  REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
    ON transition_requests, resource_suggestions FROM laf_runtime;
  GRANT SELECT, INSERT ON transition_requests, resource_suggestions TO laf_runtime;
  -- counters and feedback keep DML (upsert and prune), never TRUNCATE
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON rate_limits, learn_feedback FROM laf_runtime;
  GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limits, learn_feedback TO laf_runtime;
END $$;
