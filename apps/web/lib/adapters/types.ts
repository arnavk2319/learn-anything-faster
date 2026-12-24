// Adapter boundaries (T-128, ADR-0036 rule 2). Four I/O edges, each a plain interface with a Zod schema
// for its inputs. App code imports only from "@/lib/adapters" (the index), never an adapter or vendor SDK.
// No React, no DB here.
import { z } from "zod";

const noLineBreaks = (s: string) => !/[\r\n\0]/.test(s);

// ---------- Mailer ----------
export const MailMessageSchema = z.object({
  to: z.array(z.email()).min(1).max(50),
  from: z.email().optional(),
  // Header values must never carry CR/LF (header injection).
  subject: z.string().min(1).max(200).refine(noLineBreaks, "subject must be one line"),
  text: z.string().min(1).max(100_000),
});
export type MailMessage = z.infer<typeof MailMessageSchema>;
export interface Mailer {
  send(message: MailMessage): Promise<{ id: string }>;
}

// ---------- ObjectStore ----------
export const ObjectKeySchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._\-/]*$/, "key: letters, digits, . _ - / only; no leading slash")
  .refine(
    (k) => !k.split("/").some((p) => p === "" || p === "." || p === ".."),
    "key: bad path part",
  );
export const ObjectPrefixSchema = z
  .string()
  .max(1024)
  .regex(/^[A-Za-z0-9._\-/]*$/);
export const PutObjectSchema = z.object({
  key: ObjectKeySchema,
  body: z.instanceof(Uint8Array),
  contentType: z.string().min(1).max(200).refine(noLineBreaks).optional(),
});
export type PutObjectInput = z.infer<typeof PutObjectSchema>;
export interface StoredObject {
  body: Uint8Array;
  contentType: string | undefined;
}
export interface ObjectStore {
  put(input: PutObjectInput): Promise<void>;
  /** Resolves null when the key does not exist. */
  get(key: string): Promise<StoredObject | null>;
  /** Idempotent: deleting a missing key succeeds. */
  delete(key: string): Promise<void>;
  /** Keys under the prefix, sorted. */
  list(prefix?: string): Promise<string[]>;
}

// ---------- JobQueue ----------
export const EnqueueJobSchema = z.object({
  name: z.string().min(1).max(100),
  payload: z.record(z.string(), z.unknown()).default({}),
  // Same key twice yields one job (handlers are idempotent, ADR-0036 A5).
  idempotencyKey: z.string().min(1).max(200),
});
export type EnqueueJobInput = z.input<typeof EnqueueJobSchema>;
export interface Job {
  id: string;
  name: string;
  payload: Record<string, unknown>;
  idempotencyKey: string;
}
export interface JobQueue {
  enqueue(input: EnqueueJobInput): Promise<{ job: Job; created: boolean }>;
  /** Takes the oldest pending job, or null. A claimed job is not handed out again. */
  claimNext(): Promise<Job | null>;
  /** Marks a claimed job finished. */
  complete(id: string): Promise<void>;
}

// ---------- IdentityBroker (ADR-0022 section 1: OIDC relying party only, no user store) ----------
export const StartLoginSchema = z.object({
  redirectUri: z.url(),
  /** Opaque, signed by the caller; carries the tenant. Echoed back on the callback. */
  state: z.string().min(8).max(2000),
  loginHint: z.string().max(320).optional(),
});
export type StartLoginInput = z.infer<typeof StartLoginSchema>;
export interface LoginStart {
  authorizationUrl: string;
  /** The caller keeps these (for example in a short-lived cookie) and passes them back. */
  codeVerifier: string;
  nonce: string;
}
export const HandleCallbackSchema = z.object({
  redirectUri: z.url(),
  code: z.string().min(1).max(2000),
  state: z.string().min(1).max(2000),
  expectedState: z.string().min(1).max(2000),
  codeVerifier: z.string().min(43).max(128),
  nonce: z.string().min(8).max(200),
});
export type HandleCallbackInput = z.infer<typeof HandleCallbackSchema>;
export const VerifiedClaimsSchema = z.object({
  issuer: z.string().min(1),
  sub: z.string().min(1),
  email: z.email(),
});
export type VerifiedClaims = z.infer<typeof VerifiedClaimsSchema>;
export interface IdentityBroker {
  startLogin(input: StartLoginInput): Promise<LoginStart>;
  /** Exchanges the code (PKCE), verifies the id token, returns claims. Throws on any mismatch. */
  handleCallback(input: HandleCallbackInput): Promise<VerifiedClaims>;
}
