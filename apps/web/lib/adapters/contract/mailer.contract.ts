import { expect, it } from "vitest";
import { synthetic } from "./synthetic";
import type { Mailer } from "../types";

export interface MailerTarget {
  mailer: Mailer;
  /** Finds a delivered message by subject. Absent for sandboxes that cannot be read back. */
  retrieve?: (subject: string) => Promise<{ to: string[]; text: string } | null>;
}

export function mailerContract(target: () => MailerTarget): void {
  it("sends a message and returns an id", async () => {
    const { mailer, retrieve } = target();
    const subject = `contract ${crypto.randomUUID()}`;
    const { id } = await mailer.send({
      to: [synthetic("ada.admin")],
      subject,
      text: "hello from the contract",
    });
    expect(id).toBeTruthy();
    if (retrieve) {
      let got = null;
      for (let n = 0; n < 20 && !got; n++) {
        got = await retrieve(subject);
        if (!got) await new Promise((r) => setTimeout(r, 100));
      }
      expect(got?.to).toEqual([synthetic("ada.admin")]);
      expect(got?.text).toContain("hello from the contract");
    }
  });
  it("rejects an invalid recipient and a subject with a line break", async () => {
    const { mailer } = target();
    await expect(mailer.send({ to: ["not-an-email"], subject: "x", text: "y" })).rejects.toThrow();
    await expect(
      mailer.send({ to: [synthetic("a")], subject: "x\r\nBcc: evil", text: "y" }),
    ).rejects.toThrow();
  });
}
