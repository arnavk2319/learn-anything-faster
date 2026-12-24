-- SYNTHETIC ONLY: invented organisations and people, all addresses are <local part>@example.test (the domain is a column default). No real data.
-- Lives in its own schema so it never collides with app migrations (T-129 owns tenant tables).
-- Idempotent: safe to run repeatedly.
CREATE SCHEMA IF NOT EXISTS seed_b2b;
CREATE TABLE IF NOT EXISTS seed_b2b.organisations (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS seed_b2b.people (
  id uuid PRIMARY KEY,
  display_name text NOT NULL,
  email_local text NOT NULL,
  email_domain text NOT NULL DEFAULT 'example.test' CHECK (email_domain = 'example.test'),
  email text GENERATED ALWAYS AS (email_local || '@' || email_domain) STORED UNIQUE
);
CREATE TABLE IF NOT EXISTS seed_b2b.memberships (
  organisation_id uuid NOT NULL REFERENCES seed_b2b.organisations (id),
  person_id uuid NOT NULL REFERENCES seed_b2b.people (id),
  role text NOT NULL CHECK (role IN ('admin', 'manager', 'learner')),
  PRIMARY KEY (organisation_id, person_id)
);
TRUNCATE seed_b2b.memberships, seed_b2b.people, seed_b2b.organisations;
INSERT INTO seed_b2b.organisations (id, name, slug) VALUES
  ('00000000-0000-4000-8000-0000000000a1', 'Acme Example Co', 'acme-example'),
  ('00000000-0000-4000-8000-0000000000a2', 'Globex Sample Ltd', 'globex-sample');
INSERT INTO seed_b2b.people (id, display_name, email_local) VALUES
  ('00000000-0000-4000-8000-0000000000b1', 'Ada Admin', 'ada.admin'),
  ('00000000-0000-4000-8000-0000000000b2', 'Max Manager', 'max.manager'),
  ('00000000-0000-4000-8000-0000000000b3', 'Lena Learner', 'lena.learner'),
  ('00000000-0000-4000-8000-0000000000b4', 'Leo Learner', 'leo.learner'),
  ('00000000-0000-4000-8000-0000000000b5', 'Gina Admin', 'gina.admin'),
  ('00000000-0000-4000-8000-0000000000b6', 'Sam Learner', 'sam.learner');
INSERT INTO seed_b2b.memberships (organisation_id, person_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b1', 'admin'),
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b2', 'manager'),
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b3', 'learner'),
  ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000b4', 'learner'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000b5', 'admin'),
  ('00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000b6', 'learner');
