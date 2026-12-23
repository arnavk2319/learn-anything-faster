import * as Sentry from "@sentry/nextjs";
import { initSentry } from "@/lib/sentry/init";
import { assertAdapterConfig } from "@/lib/adapters";

export function register() {
  // Fail at startup, naming the valid values, if an *_ADAPTER variable is wrong (T-128).
  assertAdapterConfig();
  initSentry(process.env.SENTRY_DSN, "server");
}

// Captures unhandled errors from server components, route handlers and actions.
export const onRequestError = Sentry.captureRequestError;
