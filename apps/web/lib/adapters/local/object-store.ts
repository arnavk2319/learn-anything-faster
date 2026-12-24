// Local ObjectStore: S3 API (path style, SigV4) against MinIO, using only fetch and node:crypto.
// Refuses non-local endpoints so the local default credentials can never be sent to a real service.
import { createHash, createHmac } from "node:crypto";
import {
  ObjectKeySchema,
  ObjectPrefixSchema,
  PutObjectSchema,
  type ObjectStore,
  type PutObjectInput,
  type StoredObject,
} from "../types";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "minio"]);
const REGION = "us-east-1";
const sha256 = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const hmac = (k: string | Buffer, d: string) => createHmac("sha256", k).update(d).digest();
// RFC 3986 encoding as SigV4 requires.
const enc = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export class LocalObjectStore implements ObjectStore {
  private base: URL;
  private cfg: { endpoint: string; bucket: string; accessKey: string; secretKey: string };
  constructor(cfg: { endpoint: string; bucket: string; accessKey: string; secretKey: string }) {
    this.cfg = cfg;
    this.base = new URL(cfg.endpoint);
    if (!LOCAL_HOSTS.has(this.base.hostname)) {
      throw new Error(
        "LocalObjectStore only talks to localhost or minio; use a vendor adapter for real storage",
      );
    }
    if (!/^[a-z0-9][a-z0-9.-]{2,62}$/.test(cfg.bucket)) throw new Error("invalid bucket name");
  }

  private async request(
    method: string,
    key: string,
    query: Record<string, string> = {},
    body?: Uint8Array,
    contentType?: string,
  ): Promise<Response> {
    const path = `/${this.cfg.bucket}${key ? `/${key.split("/").map(enc).join("/")}` : ""}`;
    const qs = Object.entries(query)
      .map(([k, v]) => [enc(k), enc(v)] as const)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${v}`)
      .join("&");
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? "");
    const host = this.base.host;
    const signed = "host;x-amz-content-sha256;x-amz-date";
    const canonical = [
      method,
      path,
      qs,
      `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`,
      signed,
      payloadHash,
    ].join("\n");
    const scope = `${day}/${REGION}/s3/aws4_request`;
    const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
    const kSigning = hmac(
      hmac(hmac(hmac(`AWS4${this.cfg.secretKey}`, day), REGION), "s3"),
      "aws4_request",
    );
    const signature = createHmac("sha256", kSigning).update(toSign).digest("hex");
    const headers: Record<string, string> = {
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${this.cfg.accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
    };
    if (contentType) headers["content-type"] = contentType;
    return fetch(`${this.base.origin}${path}${qs ? `?${qs}` : ""}`, {
      method,
      headers,
      body: body as BodyInit | undefined,
    });
  }

  async put(input: PutObjectInput): Promise<void> {
    const { key, body, contentType } = PutObjectSchema.parse(input);
    const res = await this.request("PUT", key, {}, body, contentType);
    if (!res.ok) throw new Error(`object store put failed: ${res.status}`);
  }

  async get(key: string): Promise<StoredObject | null> {
    const res = await this.request("GET", ObjectKeySchema.parse(key));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`object store get failed: ${res.status}`);
    return {
      body: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get("content-type") ?? undefined,
    };
  }

  async delete(key: string): Promise<void> {
    const res = await this.request("DELETE", ObjectKeySchema.parse(key));
    if (!res.ok && res.status !== 404) throw new Error(`object store delete failed: ${res.status}`);
  }

  async list(prefix = ""): Promise<string[]> {
    const p = ObjectPrefixSchema.parse(prefix);
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const q: Record<string, string> = { "list-type": "2", prefix: p };
      if (token) q["continuation-token"] = token;
      const res = await this.request("GET", "", q);
      if (!res.ok) throw new Error(`object store list failed: ${res.status}`);
      const xml = await res.text();
      for (const m of xml.matchAll(/<Key>([^<]*)<\/Key>/g))
        keys.push((m[1] ?? "").replaceAll("&amp;", "&"));
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
        ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(xml)?.[1]
        : undefined;
    } while (token);
    return keys.sort();
  }
}
