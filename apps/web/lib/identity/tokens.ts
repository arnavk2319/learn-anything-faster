// Opaque 256-bit tokens. Only the sha256 hex is ever stored or compared in SQL (T-133 design s2).
import { createHash, randomBytes } from "node:crypto";

export const hashToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

/** 32 random bytes as 43 base64url chars, plus the hash to store. */
export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
