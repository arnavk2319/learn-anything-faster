/* global process, Buffer, URL, URLSearchParams, console */
// Fake OIDC provider for LOCAL DEV AND CI ONLY. Not a secure identity provider: it signs tokens
// for whichever subject the caller asks for, with a key generated fresh on every start.
// Endpoints: discovery, JWKS, authorize (auto-approves), token. No dependencies (node:crypto only).
import { createServer } from "node:http";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";

const PORT = Number(process.env.OIDC_PORT ?? 9100);
const ISSUER = process.env.OIDC_ISSUER ?? `http://localhost:${PORT}`;
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SYNTHETIC_DOMAIN = "example.test";
const KID = "local-dev-key";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };
const codes = new Map(); // code -> { sub, email, nonce }

const b64 = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
function sign(claims) {
  const head = b64({ alg: "RS256", typ: "JWT", kid: KID });
  const body = b64(claims);
  const sig = createSign("RSA-SHA256")
    .update(`${head}.${body}`)
    .sign(privateKey)
    .toString("base64url");
  return `${head}.${body}.${sig}`;
}
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", ISSUER);
  if (url.pathname === "/.well-known/openid-configuration") {
    return json(res, 200, {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      jwks_uri: `${ISSUER}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      scopes_supported: ["openid", "email", "profile"],
    });
  }
  if (url.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
  if (url.pathname === "/authorize") {
    // login_hint selects the synthetic person, e.g. login_hint=<address of a seeded person>
    const email = url.searchParams.get("login_hint") ?? `ada.admin@${SYNTHETIC_DOMAIN}`;
    const code = randomUUID();
    codes.set(code, {
      sub: `local|${email}`,
      email,
      nonce: url.searchParams.get("nonce") ?? undefined,
    });
    const back = new URL(url.searchParams.get("redirect_uri") ?? `${ISSUER}/`);
    back.searchParams.set("code", code);
    const state = url.searchParams.get("state");
    if (state) back.searchParams.set("state", state);
    res.writeHead(302, { location: back.toString() });
    return res.end();
  }
  if (url.pathname === "/token" && req.method === "POST") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const form = new URLSearchParams(raw);
    const entry = codes.get(form.get("code") ?? "");
    if (!entry) return json(res, 400, { error: "invalid_grant" });
    codes.delete(form.get("code"));
    const now = Math.floor(Date.now() / 1000);
    const idToken = sign({
      iss: ISSUER,
      aud: form.get("client_id") ?? "local-client",
      sub: entry.sub,
      email: entry.email,
      email_verified: true,
      nonce: entry.nonce,
      iat: now,
      exp: now + 300,
    });
    return json(res, 200, {
      access_token: randomUUID(),
      token_type: "Bearer",
      expires_in: 300,
      id_token: idToken,
    });
  }
  json(res, 404, { error: "not_found" });
}).listen(PORT, "0.0.0.0", () => console.log(`fake oidc listening on ${PORT}, issuer ${ISSUER}`));
