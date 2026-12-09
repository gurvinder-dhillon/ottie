import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { simpleParser } from "mailparser";
import { SMTPServer } from "smtp-server";
import { OttieKernel } from "@ottie-ai/core";
import { Journal, getExecutor, journalExecutorPlugin } from "@ottie-ai/journal";
import { NotInWorkflowError, createRuntime, workflow, z } from "@ottie-ai/sdk";
import {
  createPlugin,
  markGraphRead,
  markImapRead,
  readGraphEmails,
  readImapEmails,
  sendGraphEmail,
  sendSmtpEmail,
} from "./index.js";
import type { EmailMessage } from "./index.js";
import { email, emailSteps } from "./steps.js";

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ottie-email-"));
  dirs.push(dir);
  return dir;
}

interface CapturedSmtpMessage {
  readonly authUser: string | undefined;
  readonly mailFrom: string;
  readonly rcptTo: string[];
  readonly raw: Buffer;
}

async function startLocalSmtpServer(expectedUser: string, expectedPass: string) {
  const received: CapturedSmtpMessage[] = [];
  const server = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    onAuth(auth, _session, callback) {
      if (auth.username === expectedUser && auth.password === expectedPass) {
        callback(null, { user: auth.username });
      } else {
        callback(new Error("Invalid credentials"));
      }
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        received.push({
          authUser: typeof session.user === "string" ? session.user : undefined,
          mailFrom: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
          rcptTo: session.envelope.rcptTo.map((r) => r.address),
          raw: Buffer.concat(chunks),
        });
        callback();
      });
    },
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.server.address() as AddressInfo).port;
  return {
    port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface StoredImapMessage {
  readonly uid: number;
  readonly flags: Set<string>;
  readonly raw: string;
}

/** Minimal RFC-3501 IMAP4rev1 TCP test server compatible with `ImapFlow`. */
async function startLocalImapServer(expectedUser: string, expectedPass: string, initialMessages: StoredImapMessage[]) {
  const messages = initialMessages.map((m) => ({ ...m, flags: new Set(m.flags) }));
  const server = createTcpServer((socket) => {
    socket.write("* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] Ottie Local IMAP Ready\r\n");
    let buffer = "";
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const firstSpace = line.indexOf(" ");
        if (firstSpace === -1) continue;
        const tag = line.slice(0, firstSpace);
        const rest = line.slice(firstSpace + 1).trim();
        const upper = rest.toUpperCase();

        if (upper.startsWith("CAPABILITY")) {
          socket.write("* CAPABILITY IMAP4rev1\r\n");
          socket.write(`${tag} OK CAPABILITY completed\r\n`);
        } else if (upper.startsWith("LOGIN ")) {
          const match = /^LOGIN\s+"?([^"\s]+)"?\s+"?([^"\s]+)"?$/i.exec(rest);
          if (match?.[1] === expectedUser && match[2] === expectedPass) {
            socket.write(`${tag} OK LOGIN completed\r\n`);
          } else {
            socket.write(`${tag} NO LOGIN failed\r\n`);
          }
        } else if (upper.startsWith("SELECT ") || upper.startsWith("EXAMINE ")) {
          socket.write(`* ${messages.length} EXISTS\r\n`);
          socket.write("* 0 RECENT\r\n");
          socket.write("* OK [UIDVALIDITY 1] UIDs valid\r\n");
          socket.write(`* OK [UIDNEXT ${(messages.at(-1)?.uid ?? 0) + 1}] Predicted next UID\r\n`);
          socket.write("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)\r\n");
          socket.write(`${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (upper.startsWith("UID SEARCH ")) {
          const query = upper.slice("UID SEARCH ".length);
          const matched = messages.filter((m) => {
            if (query.includes("UNSEEN") && m.flags.has("\\Seen")) return false;
            const fromMatch = /FROM\s+"([^"]+)"/i.exec(rest);
            if (fromMatch?.[1] && !m.raw.toLowerCase().includes(fromMatch[1].toLowerCase())) return false;
            const subjMatch = /SUBJECT\s+"([^"]+)"/i.exec(rest);
            if (subjMatch?.[1] && !m.raw.toLowerCase().includes(subjMatch[1].toLowerCase())) return false;
            return true;
          });
          const uidList = matched.map((m) => m.uid).join(" ");
          socket.write(`* SEARCH${uidList ? ` ${uidList}` : ""}\r\n`);
          socket.write(`${tag} OK UID SEARCH completed\r\n`);
        } else if (upper.startsWith("UID FETCH ")) {
          const match = /^UID FETCH\s+([0-9,:]+)\s+/i.exec(rest);
          const uidSpec = match?.[1] ?? "";
          const requested = new Set<number>();
          for (const part of uidSpec.split(",")) {
            if (part.includes(":")) {
              const [a, b] = part.split(":").map((n) => Number.parseInt(n, 10));
              if (a !== undefined && b !== undefined) {
                for (const m of messages) {
                  if (m.uid >= a && m.uid <= b) requested.add(m.uid);
                }
              }
            } else {
              requested.add(Number.parseInt(part, 10));
            }
          }
          messages.forEach((m, idx) => {
            if (!requested.has(m.uid)) return;
            const rawBytes = Buffer.from(m.raw, "utf8");
            const flags = [...m.flags].join(" ");
            socket.write(`* ${idx + 1} FETCH (UID ${m.uid} FLAGS (${flags}) BODY[] {${rawBytes.length}}\r\n`);
            socket.write(rawBytes);
            socket.write(")\r\n");
          });
          socket.write(`${tag} OK UID FETCH completed\r\n`);
        } else if (upper.startsWith("UID STORE ")) {
          const match = /^UID STORE\s+(\d+)\s+\+FLAGS(?:\.SILENT)?\s+\(([^)]+)\)/i.exec(rest);
          const uid = match?.[1] ? Number.parseInt(match[1], 10) : NaN;
          const flags = match?.[2]?.split(/\s+/).filter(Boolean) ?? [];
          const msg = messages.find((m) => m.uid === uid);
          if (msg) {
            for (const f of flags) msg.flags.add(f);
          }
          socket.write(`${tag} OK UID STORE completed\r\n`);
        } else if (upper.startsWith("NOOP")) {
          socket.write(`${tag} OK NOOP completed\r\n`);
        } else if (upper.startsWith("LOGOUT")) {
          socket.write("* BYE Ottie Local IMAP logging out\r\n");
          socket.write(`${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} OK ${rest.split(" ")[0] ?? ""} completed\r\n`);
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    messages,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startLocalGraphMock(expectedToken: string) {
  const sentPayloads: unknown[] = [];
  const queries: string[] = [];
  const storedMessages = [
    {
      id: "graph-msg-1",
      internetMessageId: "<inv-001@acme.test>",
      subject: "Invoice #1042 Ready",
      from: { emailAddress: { name: "Billing", address: "billing@acme.test" } },
      toRecipients: [{ emailAddress: { address: "ops@acme.test" } }],
      body: { contentType: "Text", content: "Please process invoice #1042." },
      receivedDateTime: "2026-04-05T09:30:00.000Z",
      isRead: false,
      hasAttachments: true,
    },
    {
      id: "graph-msg-2",
      internetMessageId: "<note-002@acme.test>",
      subject: "Weekly status",
      from: { emailAddress: { address: "team@acme.test" } },
      toRecipients: [{ emailAddress: { address: "ops@acme.test" } }],
      body: { contentType: "HTML", content: "<p>All green</p>" },
      receivedDateTime: "2026-04-04T08:00:00.000Z",
      isRead: true,
      hasAttachments: false,
    },
  ];
  const attachmentsByMsg: Record<
    string,
    Array<{ name: string; contentType: string; contentBytes: string; size: number }>
  > = {
    "graph-msg-1": [
      {
        name: "invoice-1042.txt",
        contentType: "text/plain",
        contentBytes: Buffer.from("INV-1042: $177.50", "utf8").toString("base64"),
        size: 17,
      },
    ],
  };

  const server = createHttpServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      // Deliberately echo the bad token to verify Threat Model T1 redaction.
      res.end(JSON.stringify({ error: { code: "InvalidAuthenticationToken", message: `bad token ${auth ?? ""}` } }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const bodyText = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "POST" && url.pathname === "/v1.0/me/sendMail") {
        sentPayloads.push(JSON.parse(bodyText));
        res.writeHead(202);
        res.end();
        return;
      }

      if (
        req.method === "GET" &&
        url.pathname.startsWith("/v1.0/me/mailFolders/") &&
        url.pathname.endsWith("/messages")
      ) {
        queries.push(url.search);
        const filter = url.searchParams.get("$filter") ?? "";
        const top = Number.parseInt(url.searchParams.get("$top") ?? "20", 10);
        const filtered = storedMessages.filter((m) => !filter.includes("isRead eq false") || !m.isRead).slice(0, top);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ value: filtered }));
        return;
      }

      const attMatch = /^\/v1\.0\/me\/messages\/([^/]+)\/attachments$/.exec(url.pathname);
      if (req.method === "GET" && attMatch?.[1]) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ value: attachmentsByMsg[attMatch[1]] ?? [] }));
        return;
      }

      const patchMatch = /^\/v1\.0\/me\/messages\/([^/]+)$/.exec(url.pathname);
      if (req.method === "PATCH" && patchMatch?.[1]) {
        const msg = storedMessages.find((m) => m.id === patchMatch[1]);
        const patch = JSON.parse(bodyText) as { isRead?: boolean };
        if (msg && patch.isRead !== undefined) msg.isRead = patch.isRead;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(msg ?? {}));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "NotFound", message: url.pathname } }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1.0`,
    sentPayloads,
    queries,
    storedMessages,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("@ottie-ai/pack-email (PH1-T15)", () => {
  it("sends email with text, HTML, CC, and attachments against a local SMTP server", async () => {
    const smtp = await startLocalSmtpServer("bot@acme.test", "smtp-secret-42");
    try {
      const result = await sendSmtpEmail(
        {
          host: "127.0.0.1",
          port: smtp.port,
          secure: false,
          ignoreTls: true,
          auth: { user: "bot@acme.test", pass: "smtp-secret-42" },
        },
        {
          from: "bot@acme.test",
          to: "finance@acme.test",
          cc: ["audit@acme.test"],
          subject: "Batch #7 complete",
          text: "Processed 4 invoices.",
          html: "<p>Processed <b>4</b> invoices.</p>",
          attachments: [
            {
              filename: "summary.csv",
              contentType: "text/csv",
              contentBase64: Buffer.from("id,total\n1,177.50\n", "utf8").toString("base64"),
            },
          ],
        },
      );

      expect(result.messageId).toBeTruthy();
      expect(result.accepted).toEqual(["finance@acme.test", "audit@acme.test"]);
      expect(smtp.received).toHaveLength(1);
      const captured = smtp.received[0];
      expect(captured?.authUser).toBe("bot@acme.test");
      expect(captured?.mailFrom).toBe("bot@acme.test");
      expect(captured?.rcptTo).toEqual(["finance@acme.test", "audit@acme.test"]);

      const parsed = await simpleParser(captured?.raw ?? Buffer.alloc(0));
      expect(parsed.subject).toBe("Batch #7 complete");
      expect(parsed.text).toContain("Processed 4 invoices.");
      expect(parsed.attachments).toHaveLength(1);
      expect(parsed.attachments[0]?.filename).toBe("summary.csv");
      expect(parsed.attachments[0]?.content.toString("utf8")).toBe("id,total\n1,177.50\n");
    } finally {
      await smtp.close();
    }
  });

  it("reads, filters, parses attachments, and marks messages read against a local IMAP server", async () => {
    const rawMimeWithAttachment = [
      "From: Billing <billing@acme.test>",
      "To: ops@acme.test",
      "Subject: Invoice #99 attached",
      "Message-ID: <inv-99@acme.test>",
      "Date: Sun, 05 Apr 2026 10:00:00 +0000",
      'Content-Type: multipart/mixed; boundary="tw-boundary"',
      "",
      "--tw-boundary",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Hello ops, invoice #99 is attached.",
      "--tw-boundary",
      'Content-Type: text/plain; name="inv-99.txt"',
      'Content-Disposition: attachment; filename="inv-99.txt"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("AMOUNT=250.00", "utf8").toString("base64"),
      "--tw-boundary--",
      "",
    ].join("\r\n");

    const rawSeenMime = [
      "From: notices@acme.test",
      "To: ops@acme.test",
      "Subject: Already handled",
      "Message-ID: <seen-1@acme.test>",
      "Date: Sat, 04 Apr 2026 08:00:00 +0000",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Old message.",
      "",
    ].join("\r\n");

    const imap = await startLocalImapServer("ops@acme.test", "imap-secret-99", [
      { uid: 101, flags: new Set(), raw: rawMimeWithAttachment },
      { uid: 102, flags: new Set(["\\Seen"]), raw: rawSeenMime },
    ]);

    try {
      const config = {
        host: "127.0.0.1",
        port: imap.port,
        secure: false,
        auth: { user: "ops@acme.test", pass: "imap-secret-99" },
      };

      const unseen = await readImapEmails(config, {
        folder: "INBOX",
        unseenOnly: true,
        includeAttachments: true,
      });
      expect(unseen).toHaveLength(1);
      expect(unseen[0]).toMatchObject({
        id: "101",
        messageId: "<inv-99@acme.test>",
        subject: "Invoice #99 attached",
        from: [{ address: "billing@acme.test", name: "Billing" }],
        to: [{ address: "ops@acme.test" }],
        read: false,
      });
      expect(unseen[0]?.text).toContain("invoice #99 is attached");
      expect(unseen[0]?.attachments).toHaveLength(1);
      expect(unseen[0]?.attachments?.[0]?.filename).toBe("inv-99.txt");
      expect(Buffer.from(unseen[0]?.attachments?.[0]?.contentBase64 ?? "", "base64").toString("utf8")).toBe(
        "AMOUNT=250.00",
      );

      await markImapRead(config, "101", "INBOX");
      expect(await readImapEmails(config, { folder: "INBOX", unseenOnly: true })).toEqual([]);
    } finally {
      await imap.close();
    }
  });

  it("sends, reads with attachments, marks read, and redacts tokens against a Microsoft Graph mock", async () => {
    const TOKEN = "graph-secret-token-77a9";
    const graph = await startLocalGraphMock(TOKEN);
    try {
      const config = { accessToken: TOKEN, baseUrl: graph.baseUrl };

      const sent = await sendGraphEmail(config, {
        to: "finance@acme.test",
        subject: "Reconciliation complete",
        text: "All totals matched.",
        attachments: [
          {
            filename: "ok.txt",
            contentType: "text/plain",
            contentBase64: Buffer.from("OK", "utf8").toString("base64"),
          },
        ],
      });
      expect(sent.accepted).toEqual(["finance@acme.test"]);
      expect(graph.sentPayloads).toHaveLength(1);

      const unread = await readGraphEmails(config, {
        folder: "Inbox",
        unseenOnly: true,
        from: "billing@acme.test",
        subject: "Invoice",
        since: "2026-04-01T00:00:00Z",
        limit: 5,
        includeAttachments: true,
      });
      expect(unread).toHaveLength(1);
      expect(unread[0]).toMatchObject({
        id: "graph-msg-1",
        subject: "Invoice #1042 Ready",
        from: [{ address: "billing@acme.test", name: "Billing" }],
        read: false,
      });
      expect(Buffer.from(unread[0]?.attachments?.[0]?.contentBase64 ?? "", "base64").toString("utf8")).toBe(
        "INV-1042: $177.50",
      );
      expect(graph.queries[0]).toContain("isRead+eq+false");

      await markGraphRead(config, "graph-msg-1");
      expect(graph.storedMessages[0]?.isRead).toBe(true);

      // Threat Model T1: invalid token error must never leak the access token.
      const BAD_TOKEN = "leaked-bearer-999";
      await expect(readGraphEmails({ accessToken: BAD_TOKEN, baseUrl: graph.baseUrl })).rejects.toThrow(/401/);
      try {
        await readGraphEmails({ accessToken: BAD_TOKEN, baseUrl: graph.baseUrl });
      } catch (err) {
        expect(String(err)).not.toContain(BAD_TOKEN);
      }
    } finally {
      await graph.close();
    }
  });

  it("runs as an Ottie activity pack inside a durable workflow with zero model calls", async () => {
    const dir = makeDir();
    const smtp = await startLocalSmtpServer("bot@acme.test", "smtp-pass");
    const graph = await startLocalGraphMock("graph-tok");
    const kernel = new OttieKernel();

    try {
      await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
      await kernel.registerPlugin(createPlugin());

      const runtime = createRuntime({ kernel, project: "finance", environment: "test" });
      const triageFlow = workflow({
        id: "finance.triage-inbox",
        version: "1.0.0",
        input: z.object({}),
        async run(ctx) {
          const messages = await ctx.step(
            "read-inbox",
            async () => {
              const res = await kernel.activities.run<{ messages: EmailMessage[] }>("email.graph-read", {
                config: { accessToken: "graph-tok", baseUrl: graph.baseUrl },
                filter: { unseenOnly: true, limit: 5 },
              });
              return res.messages.map((m) => ({
                id: m.id,
                from: m.from[0]?.address ?? "billing@acme.test",
                subject: m.subject,
              }));
            },
            { readOnly: true },
          );
          const first = messages[0];
          if (!first) return { processed: 0 };

          await ctx.step("send-ack", async () => {
            await kernel.activities.run("email.smtp-send", {
              config: {
                host: "127.0.0.1",
                port: smtp.port,
                ignoreTls: true,
                auth: { user: "bot@acme.test", pass: "smtp-pass" },
              },
              message: {
                from: "bot@acme.test",
                to: first.from,
                subject: `Re: ${first.subject}`,
                text: "Received and queued.",
              },
            });
            return true;
          });

          await ctx.step("mark-read", async () => {
            await kernel.activities.run("email.graph-mark-read", {
              config: { accessToken: "graph-tok", baseUrl: graph.baseUrl },
              messageId: first.id,
            });
            return true;
          });
          return { processed: messages.length, lastSubject: first.subject };
        },
      });

      const outcome = await runtime.run(triageFlow, {}, { runId: "email-run-1" });
      expect(outcome).toMatchObject({
        status: "completed",
        result: { processed: 1, lastSubject: "Invoice #1042 Ready" },
      });
      expect(smtp.received).toHaveLength(1);
      expect(graph.storedMessages[0]?.isRead).toBe(true);
      const summary = await getExecutor(kernel.services).eventSummary("email-run-1");
      expect(summary.model_calls).toBe(0);
    } finally {
      await kernel.dispose();
      await smtp.close();
      await graph.close();
    }
  });
});

// #233 (ADR-009 §7): the pack's activities as function-style steps journal exactly as `ctx.step` wrapping
// `kernel.activities.run` does.
describe("email steps (function style)", () => {
  /** What the journal holds for a run's steps, without timestamps. */
  function journalOf(db: string, runId: string) {
    const journal = new Journal(db);
    try {
      return journal.steps(runId).map((s) => ({
        name: s.name,
        status: s.status,
        attempts: s.attempts,
        result: s.name === "$input" ? "(input)" : journal.stepResult(runId, s.name),
      }));
    } finally {
      journal.close();
    }
  }

  it("journal exactly as ctx.step around kernel.activities.run, with mark-read keyed by message", async () => {
    const dir = makeDir();
    const db = join(dir, "journal.db");
    const kernel = new OttieKernel();
    const mocks: Array<Awaited<ReturnType<typeof startLocalGraphMock>>> = [];
    try {
      await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
      await kernel.registerPlugin(createPlugin());
      const runtime = createRuntime({ kernel, project: "finance", environment: "test" });
      const Input = z.object({ baseUrl: z.string() });
      // A type literal, not the EmailMessage interface: ctx.step's result must be assignable to Json.
      type Read = { messages: Array<{ id: string; subject: string; from: Array<{ address: string }> }> };
      const ack = (m: { subject: string; from: ReadonlyArray<{ address: string }> }) => ({
        to: m.from[0]?.address ?? "billing@acme.test",
        subject: `Re: ${m.subject}`,
        text: "Received and queued.",
      });

      const ctxFlow = workflow({
        id: "finance.triage-inbox",
        input: Input,
        async run(ctx, input) {
          const config = { accessToken: "graph-tok", baseUrl: input.baseUrl };
          const { messages } = await ctx.step(
            "email.graph-read",
            () =>
              kernel.activities.run<Read>("email.graph-read", {
                config,
                filter: { unseenOnly: true, limit: 5 },
              }),
            { readOnly: true },
          );
          for (const m of messages) {
            const message = ack(m);
            await ctx.step(`email.graph-send:${message.subject}`, () =>
              kernel.activities.run<{ accepted?: string[] }>("email.graph-send", { config, message }),
            );
            await ctx.step(`email.graph-mark-read:${m.id}`, () =>
              kernel.activities.run<{ ok: true }>("email.graph-mark-read", { config, messageId: m.id }),
            );
          }
          return messages.length;
        },
      });

      const steps = emailSteps({ graphSend: { key: (input) => input.message.subject } });
      const fnFlow = workflow(
        "finance.triage-inbox",
        async (input) => {
          const config = { accessToken: "graph-tok", baseUrl: input.baseUrl };
          const { messages } = await email.graphRead({ config, filter: { unseenOnly: true, limit: 5 } });
          for (const m of messages) {
            await steps.graphSend({ config, message: ack(m) });
            await email.graphMarkRead({ config, messageId: m.id });
          }
          return messages.length;
        },
        { input: Input },
      );

      for (const [runId, flow] of [
        ["ctx", ctxFlow],
        ["fn", fnFlow],
      ] as const) {
        const graph = await startLocalGraphMock("graph-tok");
        mocks.push(graph);
        expect(await runtime.run(flow, { baseUrl: graph.baseUrl }, { runId })).toMatchObject({
          status: "completed",
          result: 1,
        });
        expect(graph.sentPayloads).toHaveLength(1);
        expect(graph.storedMessages[0]?.isRead).toBe(true);
      }

      expect(journalOf(db, "fn").map((s) => s.name)).toEqual([
        "$input",
        "email.graph-read",
        "email.graph-send:Re: Invoice #1042 Ready",
        "email.graph-mark-read:graph-msg-1",
      ]);
      expect(journalOf(db, "fn")).toEqual(journalOf(db, "ctx"));
      // Credentials are step arguments, never journaled.
      expect(JSON.stringify(journalOf(db, "fn"))).not.toContain("graph-tok");

      await expect(email.graphRead({ config: { accessToken: "x" } })).rejects.toThrow(NotInWorkflowError);
    } finally {
      await kernel.dispose();
      for (const graph of mocks) await graph.close();
    }
  });
});
