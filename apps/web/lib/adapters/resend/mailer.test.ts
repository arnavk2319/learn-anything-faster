import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mailerContract } from "../contract/mailer.contract";
import { synthetic } from "../contract/synthetic";
import { assertAdapterConfig, createAdapters } from "../registry";
import { RESEND_URL } from "./mailer";

// Assembled so the scanner sees no key-shaped literal; this is a fake.
const KEY = ["re", "fake", "unit", "test", "key"].join("_");
const env = {
  MAILER_ADAPTER: "resend",
  RESEND_API_KEY: KEY,
  MAIL_FROM: `Laf <${synthetic("noreply")}>`,
};
const msg = { to: [synthetic("ada.admin")], subject: "hello", text: "body-secret-text" };

let fetchMock: ReturnType<typeof vi.fn>;
let logged: string[];
beforeEach(() => {
  fetchMock = vi.fn(async () => Response.json({ id: "msg_1" }));
  vi.stubGlobal("fetch", fetchMock);
  logged = [];
  for (const m of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mailer = () => createAdapters(env).mailer;
const all = (e: unknown) => `${String(e)} ${(e as Error).stack ?? ""} ${logged.join("\n")}`;

describe("Mailer contract: resend (fetch mocked)", () => {
  mailerContract(() => ({ mailer: mailer() }));
});

describe("resend adapter", () => {
  it("posts to the fixed host with the bearer key and optional reply-to", async () => {
    const m = createAdapters({ ...env, MAIL_REPLY_TO: synthetic("help") }).mailer;
    expect(await m.send(msg)).toEqual({ id: "msg_1" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(RESEND_URL);
    expect(new URL(url).host).toBe("api.resend.com");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ from: env.MAIL_FROM, to: msg.to, reply_to: synthetic("help") });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends the Authorization header only to api.resend.com on every call", async () => {
    await mailer().send(msg);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await mailer()
      .send(msg)
      .catch(() => {});
    expect(fetchMock.mock.calls.length).toBe(2);
    for (const [url, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      expect(new URL(url).host).toBe("api.resend.com");
      expect(new URL(url).protocol).toBe("https:");
      if ((init.headers as Record<string, string>).Authorization) {
        expect(new URL(url).host).toBe("api.resend.com");
      }
    }
  });

  it.each([400, 422, 429, 500, 503])(
    "maps status %i to an error without leaking, no retry",
    async (s) => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ message: `bad ${KEY}` }), { status: s }),
      );
      const e = await mailer()
        .send(msg)
        .catch((x) => x);
      expect(e).toMatchObject({ name: "MailDeliveryError", status: s });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      for (const secret of [KEY, msg.text, msg.to[0]!]) expect(all(e)).not.toContain(secret);
      expect(logged.join(" ")).toContain(`status ${s}`);
    },
  );

  it("maps a timeout and a network failure without leaking", async () => {
    for (const name of ["TimeoutError", "TypeError"]) {
      const err = Object.assign(new Error(`boom ${KEY} ${msg.text}`), { name });
      fetchMock.mockRejectedValueOnce(err);
      const e = await mailer()
        .send(msg)
        .catch((x) => x);
      expect(e).toMatchObject({ name: "MailDeliveryError" });
      for (const secret of [KEY, msg.text, msg.to[0]!]) expect(all(e)).not.toContain(secret);
    }
    expect(logged.some((l) => l.includes("timeout"))).toBe(true);
  });

  it("rejects a success response without an id", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}));
    await expect(mailer().send(msg)).rejects.toThrow(/no message id/);
  });
});

describe("startup config", () => {
  it.each([["RESEND_API_KEY"], ["MAIL_FROM"]])(
    "resend without %s fails naming it, no value",
    (v) => {
      const e = { ...env, [v]: undefined } as Record<string, string | undefined>;
      for (const run of [() => assertAdapterConfig(e), () => createAdapters(e)]) {
        expect(run).toThrow(v);
        try {
          run();
        } catch (x) {
          expect(String(x)).not.toContain(KEY);
        }
      }
    },
  );
  it("accepts a complete resend config", () => {
    expect(() => assertAdapterConfig(env)).not.toThrow();
  });
});

describe("production guard", () => {
  const prod = { NODE_ENV: "production" };
  it("production + B2B on + local mailer fails", () => {
    expect(() => assertAdapterConfig({ ...prod, B2B_ENABLED: "true" })).toThrow(/MAILER_ADAPTER/);
    expect(() =>
      assertAdapterConfig({ ...prod, B2B_ENABLED: "1", MAILER_ADAPTER: "local" }),
    ).toThrow();
  });
  it("production + B2B off + local passes", () => {
    expect(() => assertAdapterConfig(prod)).not.toThrow();
    expect(() => assertAdapterConfig({ ...prod, B2B_ENABLED: "false" })).not.toThrow();
  });
  it("production + B2B on + resend with config passes", () => {
    expect(() => assertAdapterConfig({ ...prod, ...env, B2B_ENABLED: "true" })).not.toThrow();
  });
  it("non-production + B2B on + local passes", () => {
    expect(() => assertAdapterConfig({ B2B_ENABLED: "true" })).not.toThrow();
  });
});
