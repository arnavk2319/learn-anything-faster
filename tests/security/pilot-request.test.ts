// T-150: the pilot request flow never returns or logs the submitted email.
import { afterEach, describe, expect, it, vi } from "vitest";
import { handlePilotRequest, type PilotDeps } from "../../apps/web/lib/forms/pilot";
import { createRateLimiter } from "../../apps/web/lib/forms/guard";

const EMAIL = "secret.person\x40example.test";
const BODY = { email: EMAIL, company: "Acme", transition: "other", note: "hi", website: "" };

function deps(over: Partial<PilotDeps> = {}, reports: string[] = []): PilotDeps {
  return {
    mailer: { send: async () => ({ id: "1" }) },
    inbox: "inbox\x40example.test",
    allowedTransitions: async () => [],
    limiter: createRateLimiter(5, 60_000),
    clientIp: () => "1.2.3.4",
    report: (stage, cls) => reports.push(`${stage}:${cls}`),
    windowMs: 60_000,
    ...over,
  };
}
const req = (body: unknown) =>
  new Request("http://localhost/api/pilot-request", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost", host: "localhost" },
    body: JSON.stringify(body),
  });

describe("pilot request privacy", () => {
  afterEach(() => vi.restoreAllMocks());

  it("no response body, header or log line contains the email, on success or any failure", async () => {
    const logged: string[] = [];
    for (const m of ["log", "info", "warn", "error", "debug"] as const)
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
    const reports: string[] = [];
    const seen: string[] = [];
    const cases: [unknown, Partial<PilotDeps>][] = [
      [BODY, {}], // success
      [{ ...BODY, email: "bad" }, {}], // invalid
      [{ ...BODY, website: "x" }, {}], // honeypot
      [BODY, { limiter: () => false }], // 429
      [
        BODY,
        {
          mailer: {
            send: async () => {
              throw new Error(`smtp failed for ${EMAIL}`);
            },
          },
        },
      ], // send failure
      [BODY, { inbox: undefined }],
    ];
    for (const [body, over] of cases) {
      const res = await handlePilotRequest(req(body), deps(over, reports));
      seen.push(await res.clone().text(), JSON.stringify([...res.headers.entries()]));
    }
    expect(seen.join("\n")).not.toContain(EMAIL);
    expect(logged.join("\n")).not.toContain(EMAIL);
    expect(reports.join("\n")).not.toContain(EMAIL);
  });
});
