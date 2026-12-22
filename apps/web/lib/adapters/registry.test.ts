import { describe, expect, it } from "vitest";
import { synthetic } from "./contract/synthetic";
import { assertAdapterConfig, createAdapters, MailMessageSchema, ObjectKeySchema } from "./index";

describe("adapter registry", () => {
  it("defaults to local adapters when no variable is set", () => {
    expect(() => assertAdapterConfig({})).not.toThrow();
    expect(createAdapters({}).jobQueue).toBeDefined();
  });
  it.each([
    ["MAILER_ADAPTER"],
    ["OBJECT_STORE_ADAPTER"],
    ["JOB_QUEUE_ADAPTER"],
    ["IDENTITY_BROKER_ADAPTER"],
  ])("%s=nonexistent fails naming the valid values", (name) => {
    expect(() => assertAdapterConfig({ [name]: "nonexistent" })).toThrow(
      new RegExp(`${name}="nonexistent" is not valid. Valid values: local`),
    );
    expect(() => createAdapters({ [name]: "nonexistent" })).toThrow(/Valid values/);
  });
  it("local mailer and object store refuse non-local hosts", () => {
    expect(() => createAdapters({ SMTP_URL: "smtp://smtp.example.com:25" })).toThrow(/localhost/);
    expect(() => createAdapters({ S3_ENDPOINT: "https://s3.amazonaws.com" })).toThrow(/localhost/);
  });
});

describe("input schemas", () => {
  it("reject header injection and bad keys", () => {
    expect(
      MailMessageSchema.safeParse({ to: [synthetic("a")], subject: "a\nb", text: "t" }).success,
    ).toBe(false);
    for (const k of ["../x", "/x", "a//b", "a/./b", "a b", ""]) {
      expect(ObjectKeySchema.safeParse(k).success, k).toBe(false);
    }
    expect(ObjectKeySchema.safeParse("org-1/exports/report.csv").success).toBe(true);
  });
});
