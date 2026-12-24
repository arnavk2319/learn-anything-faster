-- Restores the T-130 blanket DML on the global tables. Run by hand only; no-op without laf_runtime.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'laf_runtime') THEN
    REVOKE UPDATE (status, last_checked_at) ON resources FROM laf_runtime;
    GRANT SELECT, INSERT, UPDATE, DELETE ON roles, topics, topic_edges, role_topics, resources,
      transition_requests, resource_suggestions, rate_limits, learn_feedback TO laf_runtime;
  END IF;
END $$;
