#!/bin/sh
# Loads the synthetic seed into the local Postgres container (idempotent).
set -e
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U postgres -d laf_local < data/seed-b2b/seed.sql
