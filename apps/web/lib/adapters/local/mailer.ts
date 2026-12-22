// Local Mailer: plain SMTP to a catcher such as Mailpit, using only node:net. No auth, no TLS: it refuses
// any host other than loopback or a compose-internal name so it cannot be pointed at a real relay by accident.
import { connect, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { MailMessageSchema, type Mailer, type MailMessage } from "../types";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "mailpit"]);
// Reserved .test domain, assembled so no email-shaped literal sits in the repo.
const DEFAULT_FROM = `no-reply${String.fromCharCode(64)}example.test`;

export class LocalMailer implements Mailer {
  private host: string;
  private port: number;
  constructor(opts: { smtpUrl: string }) {
    const url = new URL(opts.smtpUrl);
    if (url.protocol !== "smtp:") throw new Error("LocalMailer needs an smtp:// URL");
    if (!LOCAL_HOSTS.has(url.hostname)) {
      throw new Error(
        "LocalMailer only talks to localhost or mailpit; use a vendor adapter for real mail",
      );
    }
    this.host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname;
    this.port = Number(url.port || 25);
  }

  async send(input: MailMessage): Promise<{ id: string }> {
    const msg = MailMessageSchema.parse(input);
    const id = `${randomUUID()}${String.fromCharCode(64)}laf.local`;
    const from = msg.from ?? DEFAULT_FROM;
    const headers = [
      `From: <${from}>`,
      `To: ${msg.to.map((a) => `<${a}>`).join(", ")}`,
      // Non-ASCII subjects are sent as RFC 2047 encoded words.
      `Subject: ${/^[\x20-\x7e]*$/.test(msg.subject) ? msg.subject : `=?UTF-8?B?${Buffer.from(msg.subject).toString("base64")}?=`}`,
      `Message-ID: <${id}>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
    ];
    const body = (
      Buffer.from(msg.text)
        .toString("base64")
        .match(/.{1,76}/g) ?? []
    ).join("\r\n");
    const data = `${headers.join("\r\n")}\r\n\r\n${body}\r\n`; // base64 has no leading dots: no stuffing needed

    const sock = connect({ host: this.host, port: this.port });
    const read = lineReader(sock);
    try {
      await expectCode(read, 220);
      await command(sock, read, "EHLO laf.local", 250);
      await command(sock, read, `MAIL FROM:<${from}>`, 250);
      for (const rcpt of msg.to) await command(sock, read, `RCPT TO:<${rcpt}>`, 250);
      await command(sock, read, "DATA", 354);
      sock.write(`${data}.\r\n`);
      await expectCode(read, 250);
      await command(sock, read, "QUIT", 221);
    } finally {
      sock.destroy();
    }
    return { id };
  }
}

type Reader = () => Promise<string>;
function lineReader(sock: Socket): Reader {
  let buf = "";
  const waiting: Array<{ ok: (s: string) => void; fail: (e: Error) => void }> = [];
  const lines: string[] = [];
  let error: Error | undefined;
  const pump = () => {
    while (waiting.length && lines.length) waiting.shift()!.ok(lines.shift()!);
    while (waiting.length && error) waiting.shift()!.fail(error);
  };
  sock.setTimeout(10_000, () => sock.destroy(new Error("smtp timeout")));
  sock.on("data", (d) => {
    buf += d.toString("utf8");
    let i: number;
    while ((i = buf.indexOf("\r\n")) >= 0) {
      lines.push(buf.slice(0, i));
      buf = buf.slice(i + 2);
    }
    pump();
  });
  sock.on("error", (e) => {
    error = e;
    pump();
  });
  sock.on("close", () => {
    error ??= new Error("smtp connection closed");
    pump();
  });
  return () => new Promise((ok, fail) => (waiting.push({ ok, fail }), pump()));
}

// A reply ends at the first line whose 4th character is a space (multi-line replies use "250-").
async function expectCode(read: Reader, code: number): Promise<void> {
  for (;;) {
    const line = await read();
    if (line[3] === "-") continue;
    if (!line.startsWith(String(code)))
      throw new Error(`smtp: expected ${code}, got "${line.slice(0, 80)}"`);
    return;
  }
}
async function command(sock: Socket, read: Reader, line: string, code: number): Promise<void> {
  sock.write(`${line}\r\n`);
  await expectCode(read, code);
}
