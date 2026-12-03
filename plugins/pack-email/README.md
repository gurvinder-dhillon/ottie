# @taskwright/pack-email

Send and read email inside Taskwright flows over **SMTP/IMAP** (wrapping [`nodemailer`](https://www.npmjs.com/package/nodemailer), [`imapflow`](https://www.npmjs.com/package/imapflow), and [`mailparser`](https://www.npmjs.com/package/mailparser)) or **Microsoft Graph** (using Node's built-in `fetch`) (PH1-T15).

Every returned message and result is plain JSON so it can be journaled directly inside `ctx.step(...)` (ADR-004). Credentials are never echoed in errors or return values (Threat Model T1).

## Direct helpers in flows

### SMTP & IMAP

```ts
import { markImapRead, readImapEmails, sendSmtpEmail } from "@taskwright/pack-email";

await sendSmtpEmail(
  { host: "smtp.example.com", port: 587, auth: { user: "bot@example.com", pass: process.env.SMTP_PASS } },
  {
    from: "bot@example.com",
    to: "finance@example.com",
    subject: "Invoice batch complete",
    text: "Processed 12 invoices.",
  },
);

const messages = await readImapEmails(
  { host: "imap.example.com", port: 993, secure: true, auth: { user: "bot@example.com", pass: process.env.IMAP_PASS } },
  { folder: "INBOX", unseenOnly: true, limit: 20, includeAttachments: true },
);

for (const msg of messages) {
  await markImapRead(imapConfig, msg.id, "INBOX");
}
```

### Microsoft Graph

```ts
import { markGraphRead, readGraphEmails, sendGraphEmail } from "@taskwright/pack-email";

const graph = { accessToken: process.env.GRAPH_TOKEN ?? "" };

await sendGraphEmail(graph, {
  to: "finance@example.com",
  subject: "Invoice batch complete",
  text: "Processed 12 invoices.",
});

const inbox = await readGraphEmails(graph, {
  folder: "Inbox",
  unseenOnly: true,
  limit: 20,
  includeAttachments: true,
});

for (const msg of inbox) {
  await markGraphRead(graph, msg.id);
}
```

## Activity pack plugin

Register the plugin in a `TaskwrightKernel` (or add `"@taskwright/pack-email"` to `taskwright.config.json`):

```ts
import { createPlugin } from "@taskwright/pack-email";

await kernel.registerPlugin(createPlugin());
const { messages } = await kernel.activities.run("email.graph-read", {
  config: { accessToken: token },
  filter: { unseenOnly: true, limit: 10 },
});
```

Provided activities:

- `email.smtp-send` — send an email via SMTP
- `email.imap-read` — read messages from an IMAP mailbox
- `email.imap-mark-read` — mark an IMAP message as `\Seen`
- `email.graph-send` — send an email via Microsoft Graph
- `email.graph-read` — list and read messages via Microsoft Graph
- `email.graph-mark-read` — mark a Microsoft Graph message as read

Licence: Apache-2.0.
