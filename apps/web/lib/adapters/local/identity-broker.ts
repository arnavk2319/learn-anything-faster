// Local IdentityBroker: OIDC authorization-code flow with PKCE against the fake provider (infra/oidc), using
// only fetch and node:crypto. The id token signature (RS256) is verified against the provider's JWKS.
// Relying party only: no user store, no sessions (ADR-0022 section 1).
import {
  createHash,
  createPublicKey,
  createVerify,
  randomBytes,
} from "node:crypto";
import {
  HandleCallbackSchema,
  StartLoginSchema,
  VerifiedClaimsSchema,
  type HandleCallbackInput,
  type IdentityBroker,
  type LoginStart,
  type StartLoginInput,
  type VerifiedClaims,
} from "../types";

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

export class LocalIdentityBroker implements IdentityBroker {
  private discovery?: Promise<Discovery>;
  private cfg: { issuer: string; clientId: string };
  constructor(cfg: { issuer: string; clientId: string }) {
    this.cfg = cfg;
  }

  private getDiscovery(): Promise<Discovery> {
    this.discovery ??= fetch(
      `${this.cfg.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`,
    ).then(async (r) => {
      if (!r.ok) throw new Error(`oidc discovery failed: ${r.status}`);
      const d = (await r.json()) as Discovery;
      if (d.issuer !== this.cfg.issuer) throw new Error("oidc issuer mismatch in discovery");
      return d;
    });
    this.discovery.catch(() => (this.discovery = undefined)); // retry next call after a failure
    return this.discovery;
  }

  async startLogin(input: StartLoginInput): Promise<LoginStart> {
    const i = StartLoginSchema.parse(input);
    const d = await this.getDiscovery();
    const codeVerifier = randomBytes(32).toString("base64url"); // 43 chars
    const nonce = randomBytes(16).toString("base64url");
    const url = new URL(d.authorization_endpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.cfg.clientId);
    url.searchParams.set("redirect_uri", i.redirectUri);
    url.searchParams.set("scope", "openid email");
    url.searchParams.set("state", i.state);
    url.searchParams.set("nonce", nonce);
    url.searchParams.set(
      "code_challenge",
      createHash("sha256").update(codeVerifier).digest("base64url"),
    );
    url.searchParams.set("code_challenge_method", "S256");
    if (i.loginHint) url.searchParams.set("login_hint", i.loginHint);
    return { authorizationUrl: url.toString(), codeVerifier, nonce };
  }

  async handleCallback(input: HandleCallbackInput): Promise<VerifiedClaims> {
    const i = HandleCallbackSchema.parse(input);
    if (i.state !== i.expectedState) throw new Error("oidc state mismatch");
    const d = await this.getDiscovery();
    const res = await fetch(d.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: i.code,
        redirect_uri: i.redirectUri,
        client_id: this.cfg.clientId,
        code_verifier: i.codeVerifier,
      }),
    });
    if (!res.ok) throw new Error(`oidc token exchange failed: ${res.status}`);
    const tokens = (await res.json()) as { id_token?: string };
    if (!tokens.id_token) throw new Error("oidc response had no id_token");
    const claims = await this.verifyIdToken(tokens.id_token, d, i.nonce);
    return VerifiedClaimsSchema.parse({ issuer: claims.iss, sub: claims.sub, email: claims.email });
  }

  private async verifyIdToken(token: string, d: Discovery, nonce: string) {
    const parts = token.split(".");
    if (parts.length !== 3) throw new Error("malformed id token");
    const [h = "", p = "", s = ""] = parts;
    const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== "RS256") throw new Error("unsupported id token algorithm"); // never trust "none"
    const jwks = (await (await fetch(d.jwks_uri)).json()) as {
      keys: Array<JsonWebKey & { kid?: string }>;
    };
    const jwk = jwks.keys.find((k) => k.kid === header.kid);
    if (!jwk) throw new Error("id token key not found");
    const ok = createVerify("RSA-SHA256")
      .update(`${h}.${p}`)
      .verify(createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(s, "base64url"));
    if (!ok) throw new Error("id token signature invalid");
    const c = JSON.parse(Buffer.from(p, "base64url").toString("utf8")) as {
      iss?: string;
      aud?: string | string[];
      sub?: string;
      email?: string;
      nonce?: string;
      exp?: number;
    };
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    if (c.iss !== d.issuer) throw new Error("id token issuer mismatch");
    if (!aud.includes(this.cfg.clientId)) throw new Error("id token audience mismatch");
    if (typeof c.exp !== "number" || c.exp * 1000 < Date.now()) throw new Error("id token expired");
    if (c.nonce !== nonce) throw new Error("id token nonce mismatch");
    return c;
  }
}
