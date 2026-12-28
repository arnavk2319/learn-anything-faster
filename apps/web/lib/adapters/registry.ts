import type { IdentityBroker, JobQueue, Mailer, ObjectStore } from "./types";
import { LocalIdentityBroker } from "./local/identity-broker";
import { LocalMailer } from "./local/mailer";
import { ResendMailer, resendConfigFromEnv } from "./resend/mailer";
import { MemoryJobQueue } from "./local/job-queue";
import { LocalObjectStore } from "./local/object-store";

type Env = Record<string, string | undefined>;
type Factory<T> = (env: Env) => T;

// One entry per interface: the env var that picks the adapter and the adapters it may pick.
// Add a vendor adapter by adding a key here (T-129 onwards); `local` is the default.
const registries = {
  mailer: {
    envVar: "MAILER_ADAPTER",
    adapters: {
      local: (env) => new LocalMailer({ smtpUrl: env.SMTP_URL ?? "smtp://localhost:1025" }),
      resend: (env) => new ResendMailer(resendConfigFromEnv(env)),
    },
  },
  objectStore: {
    envVar: "OBJECT_STORE_ADAPTER",
    adapters: {
      local: (env) =>
        new LocalObjectStore({
          endpoint: env.S3_ENDPOINT ?? "http://localhost:9000",
          bucket: env.S3_BUCKET ?? "laf-local",
          // Local MinIO defaults only (docs/dev/local-stack.md); real values come from the environment.
          accessKey: env.S3_ACCESS_KEY ?? "minioadmin",
          secretKey: env.S3_SECRET_KEY ?? "minioadmin", // gitleaks:allow public MinIO dev default, not a secret
        }),
    },
  },
  jobQueue: {
    envVar: "JOB_QUEUE_ADAPTER",
    adapters: { local: () => new MemoryJobQueue() },
  },
  identityBroker: {
    envVar: "IDENTITY_BROKER_ADAPTER",
    adapters: {
      local: (env) =>
        new LocalIdentityBroker({
          issuer: env.OIDC_ISSUER ?? "http://localhost:9100",
          clientId: env.OIDC_CLIENT_ID ?? "local-client",
        }),
    },
  },
} satisfies Record<string, { envVar: string; adapters: Record<string, Factory<unknown>> }>;

export interface AdapterSet {
  mailer: Mailer;
  objectStore: ObjectStore;
  jobQueue: JobQueue;
  identityBroker: IdentityBroker;
}
type Kind = keyof typeof registries;

function chosenName(kind: Kind, env: Env): string {
  const reg = registries[kind];
  const name = env[reg.envVar] || "local";
  const valid = Object.keys(reg.adapters);
  if (!valid.includes(name)) {
    throw new Error(`${reg.envVar}="${name}" is not valid. Valid values: ${valid.join(", ")}`);
  }
  return name;
}

/** Fails fast (call at startup) when any *_ADAPTER variable names an unknown adapter. */
export function assertAdapterConfig(env: Env = process.env): void {
  for (const kind of Object.keys(registries) as Kind[]) chosenName(kind, env);
  if (chosenName("mailer", env) === "resend") resendConfigFromEnv(env); // names the variable, never a value
  // Production B2B must not run on the loopback mailer (T-160). B2B off: unchanged. Skipped during `next build`.
  const b2bOn = ["true", "1"].includes(env.B2B_ENABLED?.trim().toLowerCase() ?? "");
  if (
    env.NODE_ENV === "production" &&
    env.NEXT_PHASE !== "phase-production-build" &&
    b2bOn &&
    chosenName("mailer", env) === "local"
  ) {
    throw new Error(
      'MAILER_ADAPTER must not be "local" in production with B2B_ENABLED on; set MAILER_ADAPTER=resend',
    );
  }
}

export function createAdapters(env: Env = process.env): AdapterSet {
  const make = <K extends Kind>(kind: K) => {
    const adapters: Record<string, Factory<unknown>> = registries[kind].adapters;
    const factory = adapters[chosenName(kind, env)];
    if (!factory) throw new Error(`no adapter for ${kind}`);
    return factory(env);
  };
  return {
    mailer: make("mailer") as Mailer,
    objectStore: make("objectStore") as ObjectStore,
    jobQueue: make("jobQueue") as JobQueue,
    identityBroker: make("identityBroker") as IdentityBroker,
  };
}

let cached: AdapterSet | undefined;
/** Process-wide adapters from process.env (the in-memory queue must be shared). */
export function getAdapters(): AdapterSet {
  return (cached ??= createAdapters(process.env));
}
