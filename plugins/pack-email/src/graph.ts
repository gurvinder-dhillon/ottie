// SPDX-License-Identifier: Apache-2.0
// Thin Microsoft Graph Mail REST API v1.0 wrapper over Node built-in `fetch` (PH1-T15, ADR-006 §11).
// Never includes access tokens or Authorization headers in thrown errors (Threat Model T1).

import { toRecipientList } from "./types.js";
import type {
  EmailAddress,
  EmailAttachment,
  EmailMessage,
  GraphConfig,
  ReadEmailFilter,
  SendEmailInput,
  SendEmailResult,
} from "./types.js";

const DEFAULT_GRAPH_BASE = "https://graph.microsoft.com/v1.0";

function userBaseUrl(config: GraphConfig): string {
  const base = (config.baseUrl ?? DEFAULT_GRAPH_BASE).replace(/\/+$/, "");
  const userPath = config.userId ? `/users/${encodeURIComponent(config.userId)}` : "/me";
  return `${base}${userPath}`;
}

function escapeOdataString(value: string): string {
  return value.replaceAll("'", "''");
}

function toGraphRecipients(list: readonly string[]): Array<{ emailAddress: { address: string } }> {
  return list.map((address) => ({ emailAddress: { address } }));
}

async function graphFetch(
  config: GraphConfig,
  url: string,
  init: { readonly method: string; readonly body?: string },
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.accessToken}`,
    Accept: "application/json",
  };
  if (init.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(url, {
    method: init.method,
    headers,
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  if (!response.ok) {
    let detail = response.statusText || `HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as { error?: { code?: string; message?: string } };
      if (payload.error?.code || payload.error?.message) {
        detail = [payload.error.code, payload.error.message].filter(Boolean).join(": ");
      }
    } catch {
      // Ignore non-JSON error bodies.
    }
    // Redact any accidental echo of the bearer token from server error messages (Threat Model T1).
    const safeDetail = config.accessToken ? detail.replaceAll(config.accessToken, "[REDACTED]") : detail;
    throw new Error(`Microsoft Graph ${init.method} failed (${response.status}): ${safeDetail}`);
  }
  return response;
}

interface GraphRecipient {
  readonly emailAddress?: { readonly address?: string; readonly name?: string };
}

interface GraphMessagePayload {
  readonly id: string;
  readonly internetMessageId?: string;
  readonly subject?: string;
  readonly from?: GraphRecipient;
  readonly toRecipients?: readonly GraphRecipient[];
  readonly ccRecipients?: readonly GraphRecipient[];
  readonly body?: { readonly contentType?: string; readonly content?: string };
  readonly bodyPreview?: string;
  readonly receivedDateTime?: string;
  readonly isRead?: boolean;
  readonly hasAttachments?: boolean;
}

interface GraphAttachmentPayload {
  readonly name?: string;
  readonly contentType?: string;
  readonly contentBytes?: string;
  readonly size?: number;
}

function mapGraphRecipient(recipient: GraphRecipient | undefined): EmailAddress[] {
  const addr = recipient?.emailAddress?.address;
  if (!addr) return [];
  return [
    {
      address: addr,
      ...(recipient?.emailAddress?.name ? { name: recipient.emailAddress.name } : {}),
    },
  ];
}

function mapGraphRecipients(recipients: readonly GraphRecipient[] | undefined): EmailAddress[] {
  if (!recipients) return [];
  return recipients.flatMap(mapGraphRecipient);
}

/** Sends an email via Microsoft Graph `POST /sendMail`. */
export async function sendGraphEmail(config: GraphConfig, message: SendEmailInput): Promise<SendEmailResult> {
  const to = toRecipientList(message.to);
  const cc = toRecipientList(message.cc);
  const bcc = toRecipientList(message.bcc);
  const isHtml = message.html !== undefined;

  const payload = {
    message: {
      subject: message.subject,
      body: {
        contentType: isHtml ? "HTML" : "Text",
        content: isHtml ? message.html : (message.text ?? ""),
      },
      toRecipients: toGraphRecipients(to),
      ...(cc.length > 0 ? { ccRecipients: toGraphRecipients(cc) } : {}),
      ...(bcc.length > 0 ? { bccRecipients: toGraphRecipients(bcc) } : {}),
      ...(message.replyTo ? { replyTo: toGraphRecipients([message.replyTo]) } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments.map((att) => ({
              "@odata.type": "#microsoft.graph.fileAttachment",
              name: att.filename,
              contentType: att.contentType,
              contentBytes: att.contentBase64,
            })),
          }
        : {}),
    },
    saveToSentItems: true,
  };

  await graphFetch(config, `${userBaseUrl(config)}/sendMail`, {
    method: "POST",
    body: JSON.stringify(payload),
  });

  return { accepted: [...to, ...cc, ...bcc] };
}

/** Lists and reads messages via Microsoft Graph `GET /mailFolders/{folder}/messages`. */
export async function readGraphEmails(config: GraphConfig, filter: ReadEmailFilter = {}): Promise<EmailMessage[]> {
  const folder = filter.folder ?? "Inbox";
  const limit = filter.limit ?? 20;
  const includeAttachments = filter.includeAttachments ?? false;

  const params = new URLSearchParams();
  params.set("$top", String(Math.max(0, limit)));
  const clauses: string[] = [];
  if (filter.unseenOnly) clauses.push("isRead eq false");
  if (filter.from) clauses.push(`from/emailAddress/address eq '${escapeOdataString(filter.from)}'`);
  if (filter.subject) clauses.push(`contains(subject,'${escapeOdataString(filter.subject)}')`);
  if (filter.since) {
    const ms = Date.parse(filter.since);
    if (Number.isNaN(ms)) throw new Error(`invalid "since" timestamp: "${filter.since}"`);
    clauses.push(`receivedDateTime ge ${new Date(ms).toISOString()}`);
  }
  if (clauses.length > 0) {
    params.set("$filter", clauses.join(" and "));
  }

  const base = userBaseUrl(config);
  const url = `${base}/mailFolders/${encodeURIComponent(folder)}/messages?${params.toString()}`;
  const res = await graphFetch(config, url, { method: "GET" });
  const data = (await res.json()) as { value?: readonly GraphMessagePayload[] };
  const rawMessages = data.value ?? [];

  const results: EmailMessage[] = [];
  for (const m of rawMessages) {
    let attachments: EmailAttachment[] | undefined;
    if (includeAttachments && m.hasAttachments) {
      const attRes = await graphFetch(config, `${base}/messages/${encodeURIComponent(m.id)}/attachments`, {
        method: "GET",
      });
      const attData = (await attRes.json()) as { value?: readonly GraphAttachmentPayload[] };
      attachments = (attData.value ?? [])
        .filter((a): a is GraphAttachmentPayload & { contentBytes: string } => typeof a.contentBytes === "string")
        .map((a) => ({
          filename: a.name ?? "attachment",
          contentType: a.contentType ?? "application/octet-stream",
          contentBase64: a.contentBytes,
          ...(a.size !== undefined ? { size: a.size } : {}),
        }));
    } else if (includeAttachments) {
      attachments = [];
    }

    const cc = mapGraphRecipients(m.ccRecipients);
    const bodyContent = m.body?.content;
    const isHtml = m.body?.contentType?.toLowerCase() === "html";

    results.push({
      id: m.id,
      ...(m.internetMessageId ? { messageId: m.internetMessageId } : {}),
      from: mapGraphRecipient(m.from),
      to: mapGraphRecipients(m.toRecipients),
      ...(cc.length > 0 ? { cc } : {}),
      subject: m.subject ?? "",
      ...(!isHtml && bodyContent !== undefined ? { text: bodyContent } : {}),
      ...(isHtml && bodyContent !== undefined ? { html: bodyContent } : {}),
      ...(m.receivedDateTime ? { date: m.receivedDateTime } : {}),
      ...(m.isRead !== undefined ? { read: m.isRead } : {}),
      ...(attachments ? { attachments } : {}),
    });
  }

  return results;
}

/** Marks a Microsoft Graph message as read via `PATCH /messages/{id}`. */
export async function markGraphRead(config: GraphConfig, messageId: string): Promise<void> {
  await graphFetch(config, `${userBaseUrl(config)}/messages/${encodeURIComponent(messageId)}`, {
    method: "PATCH",
    body: JSON.stringify({ isRead: true }),
  });
}
