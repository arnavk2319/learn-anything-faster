# Tenant provisioning runbook (T-138)

Human-run, local terminal only. No HTTP route. Uses `DATABASE_URL_RUNTIME` (laf_runtime) only.
Production use is forbidden until ADR-0024 is accepted; a non-local database also needs `ALLOW_PROD_PROVISIONING=1`.

Set once in your shell: `PLATFORM_ADMIN_EMAIL` (your address, never a tenant member), `DATABASE_URL_RUNTIME`, `APP_ORIGIN`, mail adapter env.
Every command emails a 6-digit code to `PLATFORM_ADMIN_EMAIL` and asks for it (3 attempts, 10 minutes). No terminal means refused.

- Create: `pnpm exec tsx scripts/tenant.ts create --slug acme --name "Acme" --admin-email <email>` (add `--dry-run` to validate only)
- Resend or replace the first-admin invitation (also the recovery after exit 3): `... invite --slug acme --admin-email <email>`
- Suspend or restore: `... suspend --slug acme` / `... resume --slug acme` (data kept; sessions stop working, sign-in and accept fail generically)
- Exit codes: 0 ok, 1 invalid or refused, 2 already exists, 3 tenant created but email failed, 4 identity not proven.
- Slugs cannot be changed. Erasure of a member (T-146) stays manual owner SQL, not scripted.

- Demo seed (T-139, synthetic only, never production): `pnpm exec tsx scripts/seed-demo-tenant.ts [--reset]` against a local `DATABASE_URL_RUNTIME`; tenant `demo-co`, `@example.test` emails, no mail sent. Refuses on NODE_ENV/VERCEL_ENV production or a non-local host.
