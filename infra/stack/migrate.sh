#!/bin/sh
# Applies app migrations to the local DB (reads no env file; URL is the documented local default).
set -e
DATABASE_URL="postgres://postgres:postgres@localhost:${LAF_PG_PORT:-54329}/laf_local" pnpm db:migrate
