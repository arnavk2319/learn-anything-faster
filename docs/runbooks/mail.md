# Mail (Resend) runbook

Production mail (sign-in links, invitations, pilot requests) goes through the Resend adapter (T-160, ADR-0036).

## Environment (server only)

| Variable       | Meaning                                                    | Secret |
| -------------- | ---------------------------------------------------------- | ------ |
| MAILER_ADAPTER | `resend` in production (default `local`)                   | no     |
| RESEND_API_KEY | Resend API key                                             | yes    |
| MAIL_FROM      | Verified sender, for example `Name <no-reply@your-domain>` | no     |
| MAIL_REPLY_TO  | Optional reply-to address                                  | no     |

With `MAILER_ADAPTER=resend`, a missing key or sender stops startup with a message naming the variable.
With `NODE_ENV=production` and `B2B_ENABLED` on, `MAILER_ADAPTER=local` also stops startup.

## Verify the sending domain (Resend dashboard)

1. Domains, Add Domain, enter the domain you send from.
2. Add the SPF, DKIM and (recommended) DMARC DNS records Resend shows, at your DNS host.
3. Wait for the domain to show Verified.
4. Create an API key limited to sending, and store it in the production environment only.

## Local test send

Needs an interactive terminal (it exits non-zero when stdin or stdout is piped):

    RESEND_API_KEY=<key> MAIL_FROM='Name <no-reply@your-domain>' pnpm exec tsx scripts/mail-send-test.ts you@your-domain

Never commit a key. No retries are made by the adapter; a failed send surfaces as an error to the caller.
