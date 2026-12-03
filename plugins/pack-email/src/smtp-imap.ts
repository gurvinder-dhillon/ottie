// SPDX-License-Identifier: Apache-2.0
// Thin SMTP/IMAP wrappers over `nodemailer` (MIT-0), `imapflow` (MIT), and `mailparser` (MIT) (PH1-T15, ADR-006 §11).

import { ImapFlow } from "imapflow";
import type { SearchObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { AddressObject } from "mailparser";
import nodemailer from "nodemailer";
import { toRecipientList } from "./types.js";
import type {
  EmailAddress,
  EmailAttachment,
  EmailMessage,
  ImapConfig,
  ReadEmailFilter,
  SendEmailInput,
  SendEmailResult,
  SmtpConfig,
} from "./types.js";

function extractAddresses(obj: AddressObject | AddressObject[] | undefined): EmailAddress[] {
  if (!obj) return [];
  const list = Array.isArray(obj) ? obj : [obj];
  const out: EmailAddress[] = [];
  for (const item of list) {
    for (const entry of item.value) {
      if (entry.address) {
        out.push({
          address: entry.address,
          ...(entry.name ? { name: entry.name } : {}),
        });
      }
    }
  }
  return out;
}

/** Sends an email via SMTP using `nodemailer` and closes the transport cleanly. */
export async function sendSmtpEmail(config: SmtpConfig, message: SendEmailInput): Promise<SendEmailResult> {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure ?? false,
    ...(config.ignoreTls ? { ignoreTLS: true } : {}),
    ...(config.auth ? { auth: { user: config.auth.user, pass: config.auth.pass } } : {}),
    ...(config.rejectUnauthorized !== undefined ? { tls: { rejectUnauthorized: config.rejectUnauthorized } } : {}),
  });

  try {
    const cc = toRecipientList(message.cc);
    const bcc = toRecipientList(message.bcc);
    const info = await transporter.sendMail({
      ...(message.from ? { from: message.from } : {}),
      to: toRecipientList(message.to),
      ...(cc.length > 0 ? { cc } : {}),
      ...(bcc.length > 0 ? { bcc } : {}),
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      subject: message.subject,
      ...(message.text !== undefined ? { text: message.text } : {}),
      ...(message.html !== undefined ? { html: message.html } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments.map((att) => ({
              filename: att.filename,
              contentType: att.contentType,
              content: Buffer.from(att.contentBase64, "base64"),
            })),
          }
        : {}),
    });

    const accepted = Array.isArray(info.accepted) ? info.accepted.map((a) => String(a)) : undefined;
    return {
      ...(info.messageId ? { messageId: info.messageId } : {}),
      ...(accepted ? { accepted } : {}),
    };
  } finally {
    transporter.close();
  }
}

function createImapClient(config: ImapConfig): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure ?? false,
    auth: { user: config.auth.user, pass: config.auth.pass },
    logger: false,
    ...(config.rejectUnauthorized !== undefined ? { tls: { rejectUnauthorized: config.rejectUnauthorized } } : {}),
  });
}

/** Reads messages from an IMAP mailbox using `imapflow` + `mailparser` and returns plain-JSON `EmailMessage` objects. */
export async function readImapEmails(config: ImapConfig, filter: ReadEmailFilter = {}): Promise<EmailMessage[]> {
  const client = createImapClient(config);
  const folder = filter.folder ?? "INBOX";
  const limit = filter.limit ?? 20;
  const includeAttachments = filter.includeAttachments ?? false;

  await client.connect();
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      const criteria: SearchObject = {};
      if (filter.unseenOnly) criteria.seen = false;
      if (filter.from) criteria.from = filter.from;
      if (filter.subject) criteria.subject = filter.subject;
      if (filter.since) {
        const ms = Date.parse(filter.since);
        if (Number.isNaN(ms)) throw new Error(`invalid "since" timestamp: "${filter.since}"`);
        criteria.since = new Date(ms);
      }

      const rawUids = await client.search(Object.keys(criteria).length > 0 ? criteria : { all: true }, { uid: true });
      const uids = Array.isArray(rawUids) ? rawUids.slice(0, Math.max(0, limit)) : [];
      if (uids.length === 0) return [];

      const messages: EmailMessage[] = [];
      for await (const msg of client.fetch(uids, { uid: true, flags: true, source: true }, { uid: true })) {
        if (!msg.source) continue;
        const parsed = await simpleParser(msg.source);
        const cc = extractAddresses(parsed.cc);
        const attachments: EmailAttachment[] | undefined = includeAttachments
          ? parsed.attachments.map((att) => ({
              filename: att.filename ?? "attachment",
              contentType: att.contentType,
              contentBase64: att.content.toString("base64"),
              size: att.size,
            }))
          : undefined;

        messages.push({
          id: String(msg.uid),
          ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
          from: extractAddresses(parsed.from),
          to: extractAddresses(parsed.to),
          ...(cc.length > 0 ? { cc } : {}),
          subject: parsed.subject ?? "",
          ...(parsed.text !== undefined ? { text: parsed.text } : {}),
          ...(typeof parsed.html === "string" ? { html: parsed.html } : {}),
          ...(parsed.date ? { date: parsed.date.toISOString() } : {}),
          read: msg.flags ? msg.flags.has("\\Seen") : undefined,
          ...(attachments ? { attachments } : {}),
        });
      }
      return messages;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

/** Marks an IMAP message (by UID) as `\Seen`. */
export async function markImapRead(config: ImapConfig, uid: string | number, folder = "INBOX"): Promise<void> {
  const numericUid = typeof uid === "number" ? uid : Number.parseInt(uid, 10);
  if (!Number.isInteger(numericUid) || numericUid <= 0) {
    throw new Error(`invalid IMAP UID: "${String(uid)}"`);
  }
  const client = createImapClient(config);
  await client.connect();
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      await client.messageFlagsAdd(String(numericUid), ["\\Seen"], { uid: true });
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}
