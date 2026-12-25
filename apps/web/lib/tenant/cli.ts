// Command logic for scripts/tenant.ts (T-138). Returns an exit code; prints only slugs, ids, counts and error class
// names: never a token, link, code, hash or connection string. Exit codes: 0 ok, 1 invalid or refused, 2 already
// exists, 3 tenant created but the invitation email failed, 4 platform admin identity not proven.
import {
  createTenant,
  emailIsMember,
  inviteAdmin,
  setTenantStatus,
  validateEmail,
  validateProvisionInput,
  validateSlug,
  normaliseEmail,
  type Outcome,
  type ProvisionDeps,
} from "./provision";
import { parsePlatformEmail, proveIdentity, type ProofDeps } from "./platform-admin";

export type CliIo = { out(s: string): void; err(s: string): void };
export interface CliDeps {
  /** Only the named variables are read, through this object. */
  env: Record<string, string | undefined>;
  provision: ProvisionDeps;
  proof: Omit<ProofDeps, "env">;
  /** Throws if the connected role is superuser, BYPASSRLS or owner. */
  assertRole(): Promise<void>;
}

const COMMANDS = ["create", "suspend", "resume", "invite"] as const;
type Command = (typeof COMMANDS)[number];

const USAGE = `usage: tsx scripts/tenant.ts <create|suspend|resume|invite> --slug <s> [--name <n>] [--admin-email <e>] [--dry-run]
  create   --slug --name --admin-email   (slugs cannot be changed later)
  invite   --slug --admin-email          (create or resend the first-admin invitation)
  suspend  --slug / resume --slug
exit codes: 0 ok, 1 invalid or refused, 2 already exists, 3 invitation email failed (tenant kept), 4 identity not proven`;

const FLAGS = new Set(["--slug", "--name", "--admin-email", "--dry-run"]);

function parseArgs(
  argv: string[],
): { cmd: Command; flags: Record<string, string>; dry: boolean } | string {
  const [cmd, ...rest] = argv;
  if (!cmd || !(COMMANDS as readonly string[]).includes(cmd)) return "unknown or missing command";
  const flags: Record<string, string> = {};
  let dry = false;
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i] ?? "";
    if (!FLAGS.has(f)) return "unknown flag";
    if (f === "--dry-run") {
      dry = true;
      continue;
    }
    const v = rest[++i];
    if (v === undefined || v.startsWith("--")) return "flag needs a value";
    flags[f.slice(2)] = v;
  }
  return { cmd: cmd as Command, flags, dry };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);

/** Production or any non-local database host needs the human's explicit flag. Never prints the URL. */
export function isProdLike(env: Record<string, string | undefined>): boolean {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production") return true;
  try {
    return !LOCAL_HOSTS.has(new URL(env.DATABASE_URL_RUNTIME ?? "").hostname);
  } catch {
    return true;
  }
}

const errClass = (e: unknown) => (e instanceof Error ? e.name : "UnknownError");

export async function runCli(argv: string[], io: CliIo, deps: CliDeps): Promise<number> {
  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    io.err(`${parsed}\n${USAGE}`);
    return 1;
  }
  const { cmd, flags, dry } = parsed;
  const slug = flags.slug ?? "";
  const needsEmail = cmd === "create" || cmd === "invite";

  // 1. input validation (no DB, no mail)
  let name = "";
  let adminEmail = "";
  if (cmd === "create") {
    const v = validateProvisionInput({ slug, name: flags.name, adminEmail: flags["admin-email"] });
    if (!v.ok) {
      io.err(v.message);
      return 1;
    }
    name = v.value.name;
    adminEmail = v.value.adminEmail;
  } else {
    const bad =
      validateSlug(slug) ?? (needsEmail ? validateEmail(flags["admin-email"] ?? "") : null);
    if (bad) {
      io.err(bad);
      return 1;
    }
    if (needsEmail) adminEmail = normaliseEmail(flags["admin-email"] ?? "");
  }
  if (dry) {
    io.out(
      `dry run: ${cmd} slug=${slug}${name ? ` name="${name}"` : ""}; no database access, no email`,
    );
    return 0;
  }

  // 2. environment guards
  if (!deps.env.DATABASE_URL_RUNTIME) {
    io.err("DATABASE_URL_RUNTIME is not set (no fallback to another connection)");
    return 1;
  }
  if (isProdLike(deps.env) && deps.env.ALLOW_PROD_PROVISIONING !== "1") {
    io.err("refused: non-local database; set ALLOW_PROD_PROVISIONING=1 (human only)");
    return 1;
  }

  // 3. platform admin identity
  const proof = await proveIdentity({ ...deps.proof, env: deps.env.PLATFORM_ADMIN_EMAIL });
  if (!proof.ok) {
    io.err(`platform admin not confirmed (${proof.reason})`);
    return 4;
  }
  const platformEmail = parsePlatformEmail(deps.env.PLATFORM_ADMIN_EMAIL) ?? "";

  try {
    await deps.assertRole();
    // Single-entity rule: the platform admin is never a member of the tenant it manages.
    const member = cmd === "create" ? false : await emailIsMember(slug, platformEmail);
    if (member || (needsEmail && adminEmail === platformEmail)) {
      io.err("refused: the platform admin email is a member of this tenant");
      return 4;
    }

    if (cmd === "suspend" || cmd === "resume") {
      const ok = await setTenantStatus(slug, cmd === "suspend" ? "suspended" : "active");
      if (!ok) {
        io.err(`tenant not found: ${slug}`);
        return 1;
      }
      io.out(`${slug}: ${cmd === "suspend" ? "suspended" : "active"}`);
      return 0;
    }

    const out: Outcome =
      cmd === "create"
        ? await createTenant(deps.provision, { slug, name, adminEmail })
        : await inviteAdmin(deps.provision, { slug, adminEmail });
    switch (out.kind) {
      case "exists":
        io.err(`already exists: ${slug}`);
        return 2;
      case "not_found":
        io.err(`tenant not found: ${slug}`);
        return 1;
      case "already_member":
        io.err("that email is already an active member; no invitation sent");
        return 1;
      case "created":
        io.out(`tenant ${out.slug} id ${out.tenantId}`);
        if (out.mailed) {
          io.out(`invitation sent to ${adminEmail}`);
          return 0;
        }
        io.err(
          `${cmd === "create" ? "tenant created, " : ""}invitation email failed (class: ${out.errorClass}); run tenant invite to resend`,
        );
        return 3;
    }
  } catch (e) {
    // Driver errors can embed host and user: only the class name is printed.
    io.err(`failed (class: ${errClass(e)})`);
    return 1;
  }
}
