// Manual Resend test-send (T-160). Refuses to run without a TTY so CI and pipes can never send mail.
// Usage: RESEND_API_KEY=... MAIL_FROM=... pnpm exec tsx scripts/mail-send-test.ts you@your-domain
import { resendConfigFromEnv, ResendMailer } from "../apps/web/lib/adapters/resend/mailer";

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("mail-send-test: refusing to run without an interactive terminal");
  process.exit(1);
}
const to = process.argv[2];
if (!to) {
  console.error("usage: mail-send-test.ts <recipient>");
  process.exit(1);
}
try {
  const mailer = new ResendMailer(resendConfigFromEnv(process.env));
  const { id } = await mailer.send({ to: [to], subject: "Resend test send", text: "Test send." });
  console.log(`sent, id ${id}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : "send failed");
  process.exit(1);
}
