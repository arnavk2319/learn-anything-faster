// One contract suite per interface, parameterised by adapter. Local adapters always run when their
// service is reachable (pnpm stack:up); otherwise the suite is skipped with a visible reason.
// A real-sandbox adapter is plugged in by env var, for example CONTRACT_MAILER_SANDBOX=<adapter name>
// (an entry in registry.ts); unset means skipped.
import { describe } from "vitest";
import { createAdapters } from "./registry";
import { identityBrokerContract } from "./contract/identity-broker.contract";
import { jobQueueContract } from "./contract/job-queue.contract";
import { synthetic } from "./contract/synthetic";
import { mailerContract } from "./contract/mailer.contract";
import { objectStoreContract } from "./contract/object-store.contract";

const env = process.env;
const MAILPIT = env.MAILPIT_URL ?? "http://localhost:8025";
const MINIO = env.S3_ENDPOINT ?? "http://localhost:9000";
const OIDC = env.OIDC_ISSUER ?? "http://localhost:9100";

async function reachable(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}
const [mailpitUp, minioUp, oidcUp] = await Promise.all([
  reachable(`${MAILPIT}/api/v1/info`),
  reachable(`${MINIO}/minio/health/live`),
  reachable(`${OIDC}/.well-known/openid-configuration`),
]);
const hint = "skipped: local stack not reachable, run `pnpm stack:up`";

interface Case<T> {
  name: string;
  up: boolean;
  make: () => T;
}

// --- Mailer ---
const mailerCases: Case<{
  mailer: ReturnType<typeof createAdapters>["mailer"];
  retrieve?: (s: string) => Promise<{ to: string[]; text: string } | null>;
}>[] = [
  {
    name: "local (Mailpit)",
    up: mailpitUp,
    make: () => ({
      mailer: createAdapters({}).mailer,
      retrieve: async (subject) => {
        const q = encodeURIComponent(`subject:"${subject}"`);
        const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=${q}`)).json()) as {
          messages: { ID: string; To: { Address: string }[] }[];
        };
        const m = list.messages[0];
        if (!m) return null;
        const full = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as {
          Text: string;
        };
        return { to: m.To.map((t) => t.Address), text: full.Text };
      },
    }),
  },
  {
    name: `sandbox (CONTRACT_MAILER_SANDBOX=${env.CONTRACT_MAILER_SANDBOX ?? "unset"})`,
    up: Boolean(env.CONTRACT_MAILER_SANDBOX),
    make: () => ({
      mailer: createAdapters({ ...env, MAILER_ADAPTER: env.CONTRACT_MAILER_SANDBOX }).mailer,
    }),
  },
];
for (const c of mailerCases) {
  describe.skipIf(!c.up)(
    `Mailer contract: ${c.name}${c.up ? "" : c.name.startsWith("sandbox") ? " (skipped: env var unset)" : ` (${hint})`}`,
    () => mailerContract(c.make),
  );
}

// --- ObjectStore ---
const storeCases: Case<ReturnType<typeof createAdapters>["objectStore"]>[] = [
  { name: "local (MinIO)", up: minioUp, make: () => createAdapters({}).objectStore },
  {
    name: `sandbox (CONTRACT_OBJECT_STORE_SANDBOX=${env.CONTRACT_OBJECT_STORE_SANDBOX ?? "unset"})`,
    up: Boolean(env.CONTRACT_OBJECT_STORE_SANDBOX),
    make: () =>
      createAdapters({ ...env, OBJECT_STORE_ADAPTER: env.CONTRACT_OBJECT_STORE_SANDBOX })
        .objectStore,
  },
];
for (const c of storeCases) {
  describe.skipIf(!c.up)(
    `ObjectStore contract: ${c.name}${c.up ? "" : c.name.startsWith("sandbox") ? " (skipped: env var unset)" : ` (${hint})`}`,
    () => objectStoreContract(c.make),
  );
}

// --- JobQueue (in memory: always runs, no stack needed) ---
describe("JobQueue contract: local (in memory)", () =>
  jobQueueContract(() => createAdapters({}).jobQueue));
describe.skipIf(!env.CONTRACT_JOB_QUEUE_SANDBOX)(
  `JobQueue contract: sandbox (CONTRACT_JOB_QUEUE_SANDBOX=${env.CONTRACT_JOB_QUEUE_SANDBOX ?? "unset"})`,
  () =>
    jobQueueContract(
      () => createAdapters({ ...env, JOB_QUEUE_ADAPTER: env.CONTRACT_JOB_QUEUE_SANDBOX }).jobQueue,
    ),
);

// --- IdentityBroker ---
// The fake provider auto-approves /authorize with a 302 back to redirect_uri carrying code and state.
async function followFakeProvider(authorizationUrl: string) {
  const res = await fetch(authorizationUrl, { redirect: "manual" });
  const back = new URL(res.headers.get("location") ?? "");
  return { code: back.searchParams.get("code") ?? "", state: back.searchParams.get("state") ?? "" };
}
describe.skipIf(!oidcUp)(
  `IdentityBroker contract: local (fake OIDC)${oidcUp ? "" : ` (${hint})`}`,
  () =>
    identityBrokerContract(() => ({
      broker: createAdapters({}).identityBroker,
      authorize: followFakeProvider,
      loginHint: synthetic("ada.admin"),
    })),
);
describe.skipIf(!env.CONTRACT_IDENTITY_SANDBOX)(
  `IdentityBroker contract: sandbox (CONTRACT_IDENTITY_SANDBOX=${env.CONTRACT_IDENTITY_SANDBOX ?? "unset"})`,
  () =>
    identityBrokerContract(() => ({
      broker: createAdapters({ ...env, IDENTITY_BROKER_ADAPTER: env.CONTRACT_IDENTITY_SANDBOX })
        .identityBroker,
      authorize: followFakeProvider, // replace with the sandbox's login driver when one exists
      loginHint: env.CONTRACT_IDENTITY_LOGIN_HINT ?? "",
    })),
);
