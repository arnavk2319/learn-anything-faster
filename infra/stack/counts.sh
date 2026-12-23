#!/bin/sh
# Prints "organisations people memberships" row counts of the synthetic seed.
docker compose exec -T postgres psql -At -F ' ' -U postgres -d laf_local -c \
  "select (select count(*) from seed_b2b.organisations), (select count(*) from seed_b2b.people), (select count(*) from seed_b2b.memberships)"
