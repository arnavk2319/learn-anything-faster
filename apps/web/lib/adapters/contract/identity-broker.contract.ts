import { expect, it } from "vitest";
import type { IdentityBroker } from "../types";

export interface IdentityTarget {
  broker: IdentityBroker;
  /** Drives the provider's login and returns the callback query (code, state). Sandbox-specific. */
  authorize: (authorizationUrl: string) => Promise<{ code: string; state: string }>;
  loginHint: string;
}

const REDIRECT = "http://localhost:3000/auth/callback";

export function identityBrokerContract(target: () => IdentityTarget): void {
  it("completes an authorization-code flow with PKCE and returns verified claims", async () => {
    const { broker, authorize, loginHint } = target();
    const state = `tenant-acme.${crypto.randomUUID()}`;
    const start = await broker.startLogin({ redirectUri: REDIRECT, state, loginHint });
    const url = new URL(start.authorizationUrl);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBeTruthy();
    const back = await authorize(start.authorizationUrl);
    const claims = await broker.handleCallback({
      redirectUri: REDIRECT,
      code: back.code,
      state: back.state,
      expectedState: state,
      codeVerifier: start.codeVerifier,
      nonce: start.nonce,
    });
    expect(claims.email).toBe(loginHint);
    expect(claims.sub).toBeTruthy();
    expect(claims.issuer).toBe(new URL(start.authorizationUrl).origin);
  });
  async function fresh() {
    const { broker, authorize, loginHint } = target();
    const state = `tenant-acme.${crypto.randomUUID()}`;
    const start = await broker.startLogin({ redirectUri: REDIRECT, state, loginHint });
    const back = await authorize(start.authorizationUrl);
    return {
      broker,
      state,
      input: {
        redirectUri: REDIRECT,
        code: back.code,
        state: back.state,
        expectedState: state,
        codeVerifier: start.codeVerifier,
        nonce: start.nonce,
      },
    };
  }
  it("rejects a mismatched state", async () => {
    const { broker, input } = await fresh();
    await expect(
      broker.handleCallback({ ...input, expectedState: "other-state-value" }),
    ).rejects.toThrow(/state/);
  });
  it("rejects a mismatched nonce", async () => {
    const { broker, input } = await fresh();
    await expect(broker.handleCallback({ ...input, nonce: "wrong-nonce-value" })).rejects.toThrow(
      /nonce/,
    );
  });
  it("rejects a reused code", async () => {
    const { broker, input } = await fresh();
    await broker.handleCallback(input);
    await expect(broker.handleCallback(input)).rejects.toThrow();
  });
}
