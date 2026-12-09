import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { OttieKernel } from "@ottie-ai/core";
import { Journal, getExecutor, journalExecutorPlugin } from "@ottie-ai/journal";
import { definePlugin, defineService } from "@ottie-ai/protocol";
import { createRuntime, workflow, z } from "@ottie-ai/sdk";
import type { FlowContext } from "@ottie-ai/sdk";
import { createOpenApiPlugin, generateOpenApiStepsCode, generateOpenApiStepsFile, parseOpenApiSpec } from "./index.js";

const BILLING_SPEC = {
  openapi: "3.0.3",
  info: { title: "Billing Mock API", version: "1.0.0" },
  components: {
    schemas: {
      CreateInvoiceRequest: {
        type: "object",
        required: ["invoiceNumber", "amount"],
        properties: {
          invoiceNumber: { type: "string" },
          amount: { type: "number" },
          currency: { type: "string", enum: ["USD", "EUR"] },
        },
      },
      Invoice: {
        type: "object",
        required: ["id", "invoiceNumber", "amount", "status"],
        properties: {
          id: { type: "string" },
          invoiceNumber: { type: "string" },
          amount: { type: "number" },
          currency: { type: "string" },
          status: { type: "string", enum: ["open", "paid"] },
        },
      },
    },
  },
  paths: {
    "/invoices": {
      get: {
        operationId: "listInvoices",
        summary: "List invoices filtered by status",
        parameters: [
          { name: "status", in: "query", required: false, schema: { type: "string", enum: ["open", "paid"] } },
        ],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { type: "array", items: { $ref: "#/components/schemas/Invoice" } },
              },
            },
          },
        },
      },
      post: {
        operationId: "createInvoice",
        summary: "Create a new invoice",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/CreateInvoiceRequest" },
            },
          },
        },
        responses: {
          "201": {
            description: "Created",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Invoice" },
              },
            },
          },
        },
      },
    },
    "/invoices/{id}": {
      get: {
        operationId: "getInvoice",
        summary: "Fetch a single invoice by id",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": {
            description: "OK",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Invoice" },
              },
            },
          },
        },
      },
    },
  },
};

const VALID_TOKEN = "tw-openapi-bearer-secret-8f1e";
const VALID_API_KEY = "tw-openapi-apikey-secret-2d4c";

type StoredInvoice = {
  id: string;
  invoiceNumber: string;
  amount: number;
  currency: string;
  status: "open" | "paid";
};

describe("@ottie-ai/pack-openapi (PH1-T12)", () => {
  let baseUrl = "";
  let server: ReturnType<typeof createServer>;
  let requestCount = 0;
  const invoices = new Map<string, StoredInvoice>();
  const dirs: string[] = [];

  function makeDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "tw-openapi-test-"));
    dirs.push(dir);
    return dir;
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      requestCount += 1;
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const authHeader = req.headers["authorization"] ?? "";
      const apiKeyHeader = req.headers["x-api-key"] ?? "";

      const authorized = authHeader === `Bearer ${VALID_TOKEN}` || apiKeyHeader === VALID_API_KEY;
      if (!authorized) {
        // Deliberately echo the received Authorization header to verify secret scrubbing (Threat Model T1).
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `Unauthorized token: ${authHeader}` }));
        return;
      }

      if (req.method === "POST" && url.pathname === "/invoices") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          invoiceNumber: string;
          amount: number;
          currency?: string;
        };
        const id = `inv-${invoices.size + 1}`;
        const record: StoredInvoice = {
          id,
          invoiceNumber: body.invoiceNumber,
          amount: body.amount,
          currency: body.currency ?? "USD",
          status: "open",
        };
        invoices.set(id, record);
        res.writeHead(201, { "content-type": "application/json", "x-echo-auth": String(authHeader) });
        res.end(JSON.stringify(record));
        return;
      }

      if (req.method === "GET" && url.pathname === "/invoices") {
        const status = url.searchParams.get("status");
        const list = [...invoices.values()].filter((inv) => (!status ? true : inv.status === status));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(list));
        return;
      }

      if (req.method === "GET" && url.pathname.startsWith("/invoices/")) {
        const id = decodeURIComponent(url.pathname.slice("/invoices/".length));
        const record = invoices.get(id);
        if (!record) {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: `Invoice ${id} not found` }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(record));
        return;
      }

      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    });

    await new Promise<void>((resolveListen) => {
      server.listen(0, "127.0.0.1", () => resolveListen());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(() => {
    invoices.clear();
    requestCount = 0;
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  it("executes generated OpenAPI activities inside an Ottie flow using flow secrets against a local mock API", async () => {
    const dir = makeDir();
    const kernel = new OttieKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    await kernel.registerPlugin(
      definePlugin({
        id: "test-secrets",
        provides: {
          services: [
            defineService("secrets", "1.0.0", {
              resolve: async (name: string) => {
                if (name === "BILLING_TOKEN") return VALID_TOKEN;
                throw new Error(`Unknown secret ${name}`);
              },
            }),
          ],
        },
      }),
    );
    await kernel.registerPlugin(
      createOpenApiPlugin({
        namespace: "billing",
        spec: BILLING_SPEC,
        baseUrl,
        auth: { type: "bearer", secret: "BILLING_TOKEN" },
      }),
    );

    const billingFlow = workflow({
      id: "billing.sync",
      input: z.object({ invoiceNumber: z.string(), amount: z.number() }),
      async run(ctx, input) {
        const created = await ctx.step(
          "create-invoice",
          () =>
            kernel.activities.run<{ status: number; data: StoredInvoice; headers: Record<string, string> }>(
              "billing.create-invoice",
              {
                body: { invoiceNumber: input.invoiceNumber, amount: input.amount, currency: "USD" },
              },
            ),
          { idempotencyKey: `create-${input.invoiceNumber}` },
        );

        const fetched = await ctx.step(
          "fetch-invoice",
          () =>
            kernel.activities.run<{ status: number; data: StoredInvoice }>("billing.get-invoice", {
              path: { id: created.data.id },
            }),
          { readOnly: true },
        );

        const openList = await ctx.step(
          "list-open",
          () =>
            kernel.activities.run<{ status: number; data: StoredInvoice[] }>("billing.list-invoices", {
              query: { status: "open" },
            }),
          { readOnly: true },
        );

        return {
          createdStatus: created.status,
          fetchedId: fetched.data.id,
          openCount: openList.data.length,
          echoHeader: created.headers["x-echo-auth"] ?? "",
        };
      },
    });

    try {
      const runtime = createRuntime({ kernel });
      const outcome = await runtime.run(
        billingFlow,
        { invoiceNumber: "INV-API-101", amount: 320.5 },
        { runId: "openapi-run-1" },
      );

      expect(outcome).toMatchObject({
        status: "completed",
        result: {
          createdStatus: 201,
          fetchedId: "inv-1",
          openCount: 1,
        },
      });
      if (outcome.status === "completed") {
        // Response header echoing the secret token must be scrubbed.
        expect(outcome.result.echoHeader).not.toContain(VALID_TOKEN);
        expect(outcome.result.echoHeader).toContain("[REDACTED]");
      }

      const events = await getExecutor(kernel.services).events("openapi-run-1");
      expect(JSON.stringify(events)).not.toContain(VALID_TOKEN);
    } finally {
      await kernel.dispose();
    }
  });

  it("validates inputs before calling HTTP, supports apiKey auth, and scrubs secrets from HTTP error responses", async () => {
    const dir = makeDir();
    const WRONG_TOKEN = "tw-wrong-secret-token-77b1";
    const kernel = new OttieKernel();
    await kernel.registerPlugin(journalExecutorPlugin({ path: join(dir, "journal.db") }));
    await kernel.registerPlugin(
      definePlugin({
        id: "test-secrets",
        provides: {
          services: [
            defineService("secrets", "1.0.0", {
              resolve: async (name: string) => {
                if (name === "API_KEY") return VALID_API_KEY;
                if (name === "BAD_TOKEN") return WRONG_TOKEN;
                throw new Error(`Unknown secret ${name}`);
              },
            }),
          ],
        },
      }),
    );
    await kernel.registerPlugin(
      createOpenApiPlugin({
        namespace: "keyed",
        spec: BILLING_SPEC,
        baseUrl,
        auth: { type: "apiKey", in: "header", name: "X-API-Key", secret: "API_KEY" },
      }),
    );
    await kernel.registerPlugin(
      createOpenApiPlugin({
        namespace: "badauth",
        spec: BILLING_SPEC,
        baseUrl,
        auth: { type: "bearer", secret: "BAD_TOKEN" },
      }),
    );

    try {
      // 1. Zod input validation rejects invalid body BEFORE hitting the HTTP server.
      await expect(
        kernel.activities.run("keyed.create-invoice", { body: { invoiceNumber: "INV-1", amount: "not-a-number" } }),
      ).rejects.toThrow();
      expect(requestCount).toBe(0);

      // 2. Valid apiKey auth succeeds.
      const res = await kernel.activities.run<{ status: number; data: unknown[] }>("keyed.list-invoices", {});
      expect(res.status).toBe(200);
      expect(res.data).toEqual([]);

      // 3. 401 error response echoing the bad bearer token has the secret scrubbed.
      let caught = "";
      try {
        await kernel.activities.run("badauth.list-invoices", {});
      } catch (err) {
        caught = err instanceof Error ? err.message : String(err);
      }
      expect(caught).toContain("HTTP 401");
      expect(caught).not.toContain(WRONG_TOKEN);
      expect(caught).toContain("[REDACTED]");
    } finally {
      await kernel.dispose();
    }
  });

  it("generates typed TypeScript step wrappers from OpenAPI specs with readOnly on GET", () => {
    const parsed = parseOpenApiSpec(BILLING_SPEC);
    expect(parsed.operations.map((o) => o.operationId)).toEqual(["listInvoices", "createInvoice", "getInvoice"]);

    const code = generateOpenApiStepsCode(parsed, { namespace: "billing" });
    expect(code).toContain("export interface CreateInvoiceInput");
    expect(code).toContain("export function createInvoiceStep(");
    expect(code).toContain("export function getInvoiceStep(");
    expect(code).toContain("{ readOnly: true, ...stepOpts }");
    expect(code).toContain('"billing.create-invoice"');
    expect(code).toContain("export function billingSteps(");
    expect(code).toContain('getInvoice: apiStep(activities, "billing.get-invoice", true, options.getInvoice)');

    const dir = makeDir();
    const specFile = join(dir, "billing.openapi.json");
    const outFile = join(dir, "generated", "billing-steps.ts");
    writeFileSync(specFile, JSON.stringify(BILLING_SPEC));
    generateOpenApiStepsFile(specFile, outFile, { namespace: "billing" });
    expect(readFileSync(outFile, "utf8")).toBe(code);
  });

  // #233 (ADR-009 §7): the generated module type-checks, and its function-style steps journal exactly as the
  // generated ctx helpers do.
  it("generated function-style steps type-check and journal exactly as the generated ctx helpers", async () => {
    const dir = makeDir();
    // The generated module imports @ottie-ai/sdk, as it would in a flow project.
    const here = dirname(fileURLToPath(import.meta.url));
    mkdirSync(join(dir, "node_modules", "@ottie-ai"), { recursive: true });
    symlinkSync(
      realpathSync(join(here, "..", "node_modules", "@ottie-ai", "sdk")),
      join(dir, "node_modules", "@ottie-ai", "sdk"),
    );
    const outFile = join(dir, "billing-steps.ts");
    writeFileSync(outFile, generateOpenApiStepsCode(BILLING_SPEC, { namespace: "billing" }));

    const ts = createRequire(import.meta.url)("typescript") as typeof import("typescript");
    const program = ts.createProgram([outFile], {
      strict: true,
      exactOptionalPropertyTypes: true,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
    expect(diagnostics).toEqual([]);

    type Created = { status: number; data: StoredInvoice; headers: Record<string, string> };
    type Generated = {
      createInvoiceStep(
        ctx: FlowContext,
        activities: unknown,
        input: unknown,
        stepName?: string,
        stepOpts?: object,
      ): Promise<Created>;
      getInvoiceStep(ctx: FlowContext, activities: unknown, input: unknown): Promise<Created>;
      billingSteps(
        activities: unknown,
        options?: object,
      ): {
        createInvoice(input: unknown): Promise<Created>;
        getInvoice(input: unknown): Promise<Created>;
      };
    };
    const generated = (await import(pathToFileURL(outFile).href)) as Generated;

    const db = join(dir, "journal.db");
    const kernel = new OttieKernel();
    try {
      await kernel.registerPlugin(journalExecutorPlugin({ path: db }));
      await kernel.registerPlugin(
        definePlugin({
          id: "test-secrets",
          provides: { services: [defineService("secrets", "1.0.0", { resolve: async () => VALID_TOKEN })] },
        }),
      );
      await kernel.registerPlugin(
        createOpenApiPlugin({
          namespace: "billing",
          spec: BILLING_SPEC,
          baseUrl,
          auth: { type: "bearer", secret: "T" },
        }),
      );
      const runtime = createRuntime({ kernel });
      const Input = z.object({ invoiceNumber: z.string() });
      const body = (invoiceNumber: string) => ({ body: { invoiceNumber, amount: 99, currency: "USD" } });

      const ctxFlow = workflow({
        id: "billing.sync",
        input: Input,
        async run(ctx, input) {
          const created = await generated.createInvoiceStep(
            ctx,
            kernel.activities,
            body(input.invoiceNumber),
            undefined,
            {
              idempotencyKey: input.invoiceNumber,
            },
          );
          const fetched = await generated.getInvoiceStep(ctx, kernel.activities, { path: { id: created.data.id } });
          return fetched.data.id;
        },
      });
      const billing = generated.billingSteps(kernel.activities, {
        createInvoice: { idempotencyKey: (input: { body: { invoiceNumber: string } }) => input.body.invoiceNumber },
      });
      const fnFlow = workflow(
        "billing.sync",
        async (input) => {
          const created = await billing.createInvoice(body(input.invoiceNumber));
          const fetched = await billing.getInvoice({ path: { id: created.data.id } });
          return fetched.data.id;
        },
        { input: Input },
      );

      // Leaves the journal as a crash inside step `name` would: that step started, later steps gone, the owner dead.
      const interruptAt = (runId: string, name: string) => {
        const sqlite = new DatabaseSync(db);
        try {
          const row = sqlite.prepare("SELECT seq FROM steps WHERE run_id = ? AND name = ?").get(runId, name) as {
            seq: number;
          };
          sqlite.prepare("DELETE FROM steps WHERE run_id = ? AND seq > ?").run(runId, row.seq);
          sqlite
            .prepare(
              "UPDATE steps SET status = 'started', result = NULL, finished_at = NULL WHERE run_id = ? AND seq = ?",
            )
            .run(runId, row.seq);
          sqlite
            .prepare(
              "UPDATE runs SET status = 'running', result = NULL, owner_id = NULL, lease_until = NULL WHERE id = ?",
            )
            .run(runId);
        } finally {
          sqlite.close();
        }
      };

      for (const [runId, flow] of [
        ["ctx", ctxFlow],
        ["fn", fnFlow],
      ] as const) {
        invoices.clear();
        const completed = { status: "completed", result: "inv-1" };
        expect(await runtime.run(flow, { invoiceNumber: "INV-233" }, { runId })).toMatchObject(completed);
        // An interrupted GET runs again (readOnly); an interrupted POST with an idempotencyKey runs again too.
        interruptAt(runId, "billing.get-invoice");
        expect(await runtime.run(flow, { invoiceNumber: "INV-233" }, { runId })).toMatchObject(completed);
        invoices.clear();
        interruptAt(runId, "billing.create-invoice");
        expect(await runtime.run(flow, { invoiceNumber: "INV-233" }, { runId })).toMatchObject(completed);
      }

      // The journal, without the response's Date header (it differs between the two runs).
      const journalOf = (runId: string) => {
        const journal = new Journal(db);
        try {
          return journal.steps(runId).map((s) => {
            const result = journal.stepResult(runId, s.name) as { headers?: Record<string, string> } | null;
            if (result?.headers) delete result.headers["date"];
            return {
              name: s.name,
              status: s.status,
              attempts: s.attempts,
              result: s.name === "$input" ? null : result,
            };
          });
        } finally {
          journal.close();
        }
      };
      expect(journalOf("fn").map((s) => s.name)).toEqual(["$input", "billing.create-invoice", "billing.get-invoice"]);
      expect(journalOf("fn")).toEqual(journalOf("ctx"));
      expect(JSON.stringify(journalOf("fn"))).not.toContain(VALID_TOKEN);
    } finally {
      await kernel.dispose();
    }
    // A full TypeScript type-check of the generated module: about 0.4 s on a Mac, over 6 s on a CI runner (#236).
  }, 60_000);
});
