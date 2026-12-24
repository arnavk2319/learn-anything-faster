# Local stack (T-127, ADR-0036)

One command starts everything the B2B work needs offline. Docker Desktop must be running.

| Command            | What it does                                                              |
| ------------------ | ------------------------------------------------------------------------- |
| `pnpm stack:up`    | `docker compose up -d --wait`, then loads the synthetic seed (idempotent) |
| `pnpm stack:down`  | Stops containers, keeps data volumes                                      |
| `pnpm stack:reset` | Drops volumes, restarts, reseeds, then applies app migrations             |

All credentials are **local-only, non-secret defaults**. Nothing here is production-like. Put overrides in an
untracked `.env.local` (Compose does not read it automatically; use `docker compose --env-file .env.local`
or export the variables). Agents never edit `.env*`.

## Services and ports

| Service                   | Host port                      | Notes                                                                                               |
| ------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------- |
| postgres (17)             | 54329                          | Same port as `docker-compose.test.yml`: stop one before starting the other. Database `laf_local`.   |
| minio                     | 9000 (S3 API), 9001 (console)  | Console: http://localhost:9001, bucket `laf-local` created at start                                 |
| mailpit                   | 1025 (SMTP), 8025 (UI and API) | UI: http://localhost:8025                                                                           |
| oidc (fake provider)      | 9100                           | `/.well-known/openid-configuration`. Dev and CI only. `login_hint` on `/authorize` picks the person |
| worker                    | none                           | Placeholder that logs "worker placeholder"; real runner is T-141                                    |
| keycloak (profile `saml`) | 8081                           | Optional: `docker compose --profile saml up -d keycloak`                                            |

## Environment variables

None are secrets. "Set by" is whoever chooses a non-default value (default: nobody).

| Name                        | Purpose                                 | Local default         | Set by    | Secret          |
| --------------------------- | --------------------------------------- | --------------------- | --------- | --------------- |
| LAF_PG_USER                 | Postgres user                           | postgres              | developer | no              |
| LAF_PG_PASSWORD             | Postgres password                       | postgres              | developer | no (local only) |
| LAF_PG_DB                   | Database name                           | laf_local             | developer | no              |
| LAF_PG_PORT                 | Host port for Postgres                  | 54329                 | developer | no              |
| LAF_S3_ACCESS_KEY           | MinIO root user                         | minioadmin            | developer | no (local only) |
| LAF_S3_SECRET_KEY           | MinIO root password                     | minioadmin            | developer | no (local only) |
| LAF_S3_BUCKET               | Bucket created at start                 | laf-local             | developer | no              |
| LAF_S3_PORT                 | Host port for the S3 API                | 9000                  | developer | no              |
| LAF_S3_CONSOLE_PORT         | Host port for the MinIO console         | 9001                  | developer | no              |
| LAF_SMTP_PORT               | Host port for Mailpit SMTP              | 1025                  | developer | no              |
| LAF_MAILPIT_UI_PORT         | Host port for the Mailpit UI            | 8025                  | developer | no              |
| LAF_OIDC_PORT               | Host port for the fake OIDC provider    | 9100                  | developer | no              |
| LAF_OIDC_ISSUER             | Issuer URL in the discovery document    | http://localhost:9100 | developer | no              |
| LAF_KEYCLOAK_PORT           | Host port for Keycloak (profile `saml`) | 8081                  | developer | no              |
| LAF_KEYCLOAK_ADMIN          | Keycloak bootstrap admin                | admin                 | developer | no (local only) |
| LAF_KEYCLOAK_ADMIN_PASSWORD | Keycloak bootstrap admin password       | admin                 | developer | no (local only) |

Proposed `.env.example` lines for the human to add (agents cannot edit it): the app reads
`DATABASE_URL=postgres://postgres:postgres@localhost:54329/laf_local` against this stack, plus
`S3_ENDPOINT=http://localhost:9000`, `S3_BUCKET=laf-local`, `SMTP_URL=smtp://localhost:1025`,
`OIDC_ISSUER=http://localhost:9100`. The adapters that read them arrive in T-128.

## Synthetic seed

`data/seed-b2b/seed.sql` loads schema `seed_b2b`: 2 organisations, 6 people, 6 memberships. Synthetic only,
`@example.test` addresses. Check with `sh infra/stack/counts.sh` (prints `2 6 6`).

## Image pins to confirm in the PR

`postgres:17`, `axllent/mailpit:v1.27.8`, `node:24-alpine`, `quay.io/keycloak/keycloak:26.4.0` (not pulled or
run by default), and MinIO by digest (`cgr.dev/chainguard/minio`; MinIO's own images were not pullable by tag
when this was built). Registry availability could not be checked online, so the human confirms the pins.
