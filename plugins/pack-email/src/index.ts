// SPDX-License-Identifier: Apache-2.0
// Taskwright Email activity pack plugin (PH1-T15, ADR-006 §4).
// Wraps `nodemailer`, `imapflow` + `mailparser`, and Microsoft Graph REST API v1.0.

import { defineActivity, definePlugin, z } from "@taskwright/protocol";
import type { DefinedPlugin } from "@taskwright/protocol";
import { markGraphRead, readGraphEmails, sendGraphEmail } from "./graph.js";
import { markImapRead, readImapEmails, sendSmtpEmail } from "./smtp-imap.js";

export * from "./types.js";
export * from "./smtp-imap.js";
export * from "./graph.js";

const EmailAddressSchema = z.object({
  address: z.string(),
  name: z.string().optional(),
});

const EmailAttachmentSchema = z.object({
  filename: z.string().min(1),
  contentType: z.string().min(1),
  contentBase64: z.string(),
  size: z.number().int().nonnegative().optional(),
});

const EmailMessageSchema = z.object({
  id: z.string(),
  messageId: z.string().optional(),
  from: z.array(EmailAddressSchema),
  to: z.array(EmailAddressSchema),
  cc: z.array(EmailAddressSchema).optional(),
  subject: z.string(),
  text: z.string().optional(),
  html: z.string().optional(),
  date: z.string().optional(),
  read: z.boolean().optional(),
  attachments: z.array(EmailAttachmentSchema).optional(),
});

const RecipientsSchema = z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]);

const SendEmailInputSchema = z.object({
  from: z.string().min(1).optional(),
  to: RecipientsSchema,
  cc: RecipientsSchema.optional(),
  bcc: RecipientsSchema.optional(),
  replyTo: z.string().min(1).optional(),
  subject: z.string(),
  text: z.string().optional(),
  html: z.string().optional(),
  attachments: z.array(EmailAttachmentSchema).optional(),
});

const SendEmailResultSchema = z.object({
  messageId: z.string().optional(),
  accepted: z.array(z.string()).optional(),
});

const ReadEmailFilterSchema = z
  .object({
    folder: z.string().min(1).optional(),
    unseenOnly: z.boolean().optional(),
    from: z.string().min(1).optional(),
    subject: z.string().min(1).optional(),
    since: z.string().min(1).optional(),
    limit: z.number().int().nonnegative().optional(),
    includeAttachments: z.boolean().optional(),
  })
  .optional();

const SmtpAuthSchema = z.object({
  user: z.string(),
  pass: z.string(),
});

const SmtpConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive(),
  secure: z.boolean().optional(),
  auth: SmtpAuthSchema.optional(),
  ignoreTls: z.boolean().optional(),
  rejectUnauthorized: z.boolean().optional(),
});

const ImapConfigSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().positive(),
  secure: z.boolean().optional(),
  auth: SmtpAuthSchema,
  rejectUnauthorized: z.boolean().optional(),
});

const GraphConfigSchema = z.object({
  accessToken: z.string().min(1),
  baseUrl: z.string().min(1).optional(),
  userId: z.string().min(1).optional(),
});

export const emailSmtpSend = defineActivity({
  id: "email.smtp-send",
  description: "Send an email message via SMTP",
  input: z.object({ config: SmtpConfigSchema, message: SendEmailInputSchema }),
  output: SendEmailResultSchema,
  run({ config, message }) {
    return sendSmtpEmail(config, message);
  },
});

export const emailImapRead = defineActivity({
  id: "email.imap-read",
  description: "Read messages from an IMAP mailbox",
  input: z.object({ config: ImapConfigSchema, filter: ReadEmailFilterSchema }),
  output: z.object({ messages: z.array(EmailMessageSchema) }),
  async run({ config, filter }) {
    return { messages: await readImapEmails(config, filter) };
  },
});

export const emailImapMarkRead = defineActivity({
  id: "email.imap-mark-read",
  description: "Mark an IMAP message (by UID) as read",
  input: z.object({
    config: ImapConfigSchema,
    uid: z.union([z.string().min(1), z.number().int().positive()]),
    folder: z.string().min(1).optional(),
  }),
  output: z.object({ ok: z.literal(true) }),
  async run({ config, uid, folder }) {
    await markImapRead(config, uid, folder);
    return { ok: true };
  },
});

export const emailGraphSend = defineActivity({
  id: "email.graph-send",
  description: "Send an email message via Microsoft Graph",
  input: z.object({ config: GraphConfigSchema, message: SendEmailInputSchema }),
  output: SendEmailResultSchema,
  run({ config, message }) {
    return sendGraphEmail(config, message);
  },
});

export const emailGraphRead = defineActivity({
  id: "email.graph-read",
  description: "Read messages from a mailbox via Microsoft Graph",
  input: z.object({ config: GraphConfigSchema, filter: ReadEmailFilterSchema }),
  output: z.object({ messages: z.array(EmailMessageSchema) }),
  async run({ config, filter }) {
    return { messages: await readGraphEmails(config, filter) };
  },
});

export const emailGraphMarkRead = defineActivity({
  id: "email.graph-mark-read",
  description: "Mark a Microsoft Graph message as read",
  input: z.object({ config: GraphConfigSchema, messageId: z.string().min(1) }),
  output: z.object({ ok: z.literal(true) }),
  async run({ config, messageId }) {
    await markGraphRead(config, messageId);
    return { ok: true };
  },
});

export const emailActivities = [
  emailSmtpSend,
  emailImapRead,
  emailImapMarkRead,
  emailGraphSend,
  emailGraphRead,
  emailGraphMarkRead,
] as const;

/** Standard plugin factory for configured loading (ADR-003, ADR-006 §4). */
export function createPlugin(): DefinedPlugin {
  return definePlugin({
    id: "pack-email",
    version: "0.1.0",
    provides: {
      activities: [...emailActivities],
    },
  });
}

export default createPlugin();
