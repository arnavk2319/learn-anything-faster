import * as Sentry from "@sentry/nextjs";
import { initSentry } from "@/lib/sentry/init";
import { assertAdapterConfig } from "@/lib/adapters";
import { assertRuntimeRoleOnStartup } from "@/lib/db";

export async function register() {
  // Fail at startup, naming the valid values, if an *_ADAPTER variable is wrong (T-128).
  assertAdapterConfig();
  // Fail at startup if the runtime DB role can bypass RLS or owns tenant tables (T-130). Skips in tests/build.
  await assertRuntimeRoleOnStartup();
  initSentry(process.env.SENTRY_DSN, "server");
}

// Captures unhandled errors from server components, route handlers and actions.
export const onRequestError = Sentry.captureRequestError;
