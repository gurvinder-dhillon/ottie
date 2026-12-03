// SPDX-License-Identifier: Apache-2.0
// Plain-JSON email data structures shared across SMTP/IMAP and Microsoft Graph (PH1-T15).

export interface EmailAddress {
  readonly address: string;
  readonly name?: string | undefined;
}

export interface EmailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly contentBase64: string;
  readonly size?: number | undefined;
}

export interface EmailMessage {
  /** Provider-specific message identifier (IMAP UID string or Microsoft Graph message id). */
  readonly id: string;
  readonly messageId?: string | undefined;
  readonly from: readonly EmailAddress[];
  readonly to: readonly EmailAddress[];
  readonly cc?: readonly EmailAddress[] | undefined;
  readonly subject: string;
  readonly text?: string | undefined;
  readonly html?: string | undefined;
  readonly date?: string | undefined;
  readonly read?: boolean | undefined;
  readonly attachments?: readonly EmailAttachment[] | undefined;
}

export interface SendEmailInput {
  readonly from?: string | undefined;
  readonly to: string | readonly string[];
  readonly cc?: string | readonly string[] | undefined;
  readonly bcc?: string | readonly string[] | undefined;
  readonly replyTo?: string | undefined;
  readonly subject: string;
  readonly text?: string | undefined;
  readonly html?: string | undefined;
  readonly attachments?: readonly EmailAttachment[] | undefined;
}

export interface SendEmailResult {
  readonly messageId?: string | undefined;
  readonly accepted?: readonly string[] | undefined;
}

export interface ReadEmailFilter {
  /** Mailbox / folder name (default `"INBOX"` for IMAP, `"Inbox"` for Microsoft Graph). */
  readonly folder?: string | undefined;
  readonly unseenOnly?: boolean | undefined;
  readonly from?: string | undefined;
  readonly subject?: string | undefined;
  /** Inclusive ISO-8601 lower bound on message date. */
  readonly since?: string | undefined;
  /** Maximum number of messages to return (default 20). */
  readonly limit?: number | undefined;
  /** Include base64-encoded attachments (default false). */
  readonly includeAttachments?: boolean | undefined;
}

export interface SmtpAuth {
  readonly user: string;
  readonly pass: string;
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly secure?: boolean | undefined;
  readonly auth?: SmtpAuth | undefined;
  readonly ignoreTls?: boolean | undefined;
  readonly rejectUnauthorized?: boolean | undefined;
}

export interface ImapConfig {
  readonly host: string;
  readonly port: number;
  readonly secure?: boolean | undefined;
  readonly auth: SmtpAuth;
  readonly rejectUnauthorized?: boolean | undefined;
}

export interface GraphConfig {
  /** OAuth2 Bearer access token for Microsoft Graph (never logged or echoed in errors). */
  readonly accessToken: string;
  /** Base Graph API URL (default `"https://graph.microsoft.com/v1.0"`). Override in tests. */
  readonly baseUrl?: string | undefined;
  /** User principal name or id; when omitted, calls `/me`. */
  readonly userId?: string | undefined;
}

export function toRecipientList(value: string | readonly string[] | undefined): string[] {
  if (value === undefined) return [];
  return typeof value === "string" ? [value] : [...value];
}
