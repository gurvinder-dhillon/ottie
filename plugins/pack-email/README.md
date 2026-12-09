# @ottie-ai/pack-email

Send and read email inside Ottie flows over **SMTP/IMAP** (wrapping [`nodemailer`](https://www.npmjs.com/package/nodemailer), [`imapflow`](https://www.npmjs.com/package/imapflow), and [`mailparser`](https://www.npmjs.com/package/mailparser)) or **Microsoft Graph** (using Node's built-in `fetch`) (PH1-T15).

Every returned message and result is plain JSON so it can be journaled directly inside a step (ADR-004). Credentials are never echoed in errors or return values (Threat Model T1).

## Steps in flows

Every activity of the pack is also a step (ADR-009): `email.graphRead(input)` runs the `email.graph-read` activity as one journaled step of the running workflow.

```ts
import { email, emailSteps } from "@ottie-ai/pack-email/steps";
import { workflow, z } from "@ottie-ai/sdk";

// A send in a loop needs a key; the journal names the calls email.graph-send:<key>.
const { graphSend } = emailSteps({ graphSend: { key: (input) => input.message.subject } });

export default workflow(
  "finance.triage-inbox",
  async (input) => {
    const config = { accessToken: process.env.GRAPH_TOKEN ?? "" };
    const { messages } = await email.graphRead({ config, filter: { folder: input.folder, unseenOnly: true } });
    for (const m of messages) {
      await graphSend({
        config,
        message: { to: m.from[0]?.address ?? "ops@example.com", subject: `Re: ${m.subject}` },
      });
      await email.graphMarkRead({ config, messageId: m.id }); // journaled as email.graph-mark-read:<id>
    }
    return messages.length;
  },
  { input: z.object({ folder: z.string() }) },
);
```

| Step                    | Activity                              | Default                                 |
| ----------------------- | ------------------------------------- | --------------------------------------- |
| `imapRead`, `graphRead` | `email.imap-read`, `email.graph-read` | `readOnly`                              |
| `smtpSend`, `graphSend` | `email.smtp-send`, `email.graph-send` | pause if interrupted (never sent twice) |
| `imapMarkRead`          | `email.imap-mark-read`                | key: `<folder>/<uid>` or `<uid>`        |
| `graphMarkRead`         | `email.graph-mark-read`               | key: the message id                     |

`emailSteps(options)` sets any step's journal `name`, `key`, `check`, `idempotencyKey`, `retry` or `postCondition` over these defaults, and `activityStep(activity, options)` makes a single activity a step. Step arguments (the config, with its credentials) are not journaled, but results are: a read step journals whole messages, attachments included when asked for. To keep only some fields, call a direct helper inside your own `step()`.

The steps need `@ottie-ai/sdk` (an optional peer dependency). They call the activity directly, with the same validation as the kernel, so no plugin has to be registered. `ctx.step` with the direct helpers or `kernel.activities.run` keeps working, and the two styles mix in one flow.

## Direct helpers in flows

### SMTP & IMAP

```ts
import { markImapRead, readImapEmails, sendSmtpEmail } from "@ottie-ai/pack-email";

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
import { markGraphRead, readGraphEmails, sendGraphEmail } from "@ottie-ai/pack-email";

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

Register the plugin in a `OttieKernel` (or add `"@ottie-ai/pack-email"` to `ottie.config.json`):

```ts
import { createPlugin } from "@ottie-ai/pack-email";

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
