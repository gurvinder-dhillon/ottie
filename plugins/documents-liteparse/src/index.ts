// SPDX-License-Identifier: Apache-2.0
// LiteParse adapter for Taskwright's `documents` service (`PH1-T14`, `CAP-26`, `ADR-006`).
// Thin wrap over `@llamaindex/liteparse` (Apache-2.0): runs parsing out-of-process with hard timeouts,
// disables OCRia-nano-1 models pending licence review, and keeps document bytes local unless cloud policy allows.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { LiteParse, ParseTimeoutError } from "@llamaindex/liteparse";
import type { LayoutBlock, ParseResult } from "@llamaindex/liteparse";
import {
  DOCUMENTS_CONTRACT_VERSION,
  DOCUMENTS_SERVICE,
  DocumentComplexityRequestSchema,
  DocumentParseRequestSchema,
  DocumentScreenshotRequestSchema,
  assertDocumentCloudPolicy,
  definePlugin,
  defineService,
  z,
} from "@taskwright/protocol";
import type {
  DefinedPlugin,
  DocumentComplexityRequest,
  DocumentComplexityResult,
  DocumentPage,
  DocumentPageScreenshot,
  DocumentParseRequest,
  DocumentParseResult,
  DocumentScreenshotRequest,
  DocumentSource,
  DocumentTable,
  DocumentsService,
  PluginFactoryContext,
} from "@taskwright/protocol";

export * from "./contract.js";

export const DOCUMENTS_LITEPARSE_PROVIDER_ID = "documents-liteparse";

const OFFICE_EXTENSIONS = new Set([".docx", ".doc", ".xlsx", ".xls", ".pptx", ".ppt", ".odt", ".ods", ".odp", ".rtf"]);
const DEFAULT_TIMEOUT_MS = 30_000;

export const LiteParsePluginOptionsSchema = z
  .object({
    /** Worker pool size for out-of-process parsing (minimum 1 to keep worker isolation and hard timeouts). */
    poolSize: z.number().int().min(1).default(1),
    /** Default hard per-operation timeout in ms (default: 30_000). */
    timeoutMs: z.number().int().positive().default(DEFAULT_TIMEOUT_MS),
    /** Whether OCR is enabled when callers omit `request.ocr` (default: false for fast born-digital parsing). */
    defaultOcr: z.boolean().default(false),
    /** Default Tesseract OCR language code (default: `"en"`). */
    ocrLanguage: z.string().min(1).default("en"),
    /** Optional local directory containing `<lang>.traineddata` files for Tesseract OCR. */
    tessdataPath: z.string().min(1).optional(),
    /** Optional OCR backend override; `"ocria-nano"` is rejected until its model licence is reviewed. */
    ocrBackend: z.string().optional(),
    /** Optional remote OCR endpoint; rejected unless the flow's `policy.allowCloud` is true. */
    ocrServerUrl: z.string().url().optional(),
  })
  .strict();

export interface LiteParseDocumentsOptions {
  readonly poolSize?: number;
  readonly timeoutMs?: number;
  readonly defaultOcr?: boolean;
  readonly ocrLanguage?: string;
  readonly tessdataPath?: string;
  readonly ocrBackend?: string;
  readonly ocrServerUrl?: string;
}

export interface ManagedLiteParseDocumentsService extends DocumentsService {
  readonly providerId: string;
  /** Closes all persistent LiteParse worker pools. */
  dispose(): Promise<void>;
}

/** Returns whether LibreOffice (`soffice`) is available on `PATH` for Office format conversion. */
export function isLibreOfficeAvailable(): boolean {
  for (const bin of ["soffice", "libreoffice"]) {
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 5_000 });
      return true;
    } catch {
      // Try next binary name.
    }
  }
  return false;
}

function assertLocalOcrBackend(ocrBackend: string | undefined): void {
  if (ocrBackend === "ocria-nano") {
    throw new Error(
      'LiteParse "ocria-nano" models remain disabled until their separate licence is reviewed; use "tesseract" instead',
    );
  }
  if (ocrBackend !== undefined && ocrBackend !== "tesseract") {
    throw new Error(`Unsupported LiteParse OCR backend "${ocrBackend}": expected "tesseract"`);
  }
}

async function withTempSourcePath<T>(source: DocumentSource, fn: (filePath: string) => Promise<T>): Promise<T> {
  if ("path" in source) {
    return fn(source.path);
  }
  const dir = mkdtempSync(join(tmpdir(), "tw-doc-"));
  const ext = extname(source.filename ?? "") || ".pdf";
  const filePath = join(dir, `input${ext}`);
  try {
    writeFileSync(filePath, Buffer.from(source.bytesBase64, "base64"));
    return await fn(filePath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withHardTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new ParseTimeoutError(`${label} timed out after ${timeoutMs}ms`, label, timeoutMs));
        }, timeoutMs);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatOfficeErrorIfApplicable(err: unknown, source: DocumentSource): Error {
  const ext = extname("path" in source ? source.path : (source.filename ?? "")).toLowerCase();
  const base = err instanceof Error ? err : new Error(String(err));
  if (
    OFFICE_EXTENSIONS.has(ext) &&
    /soffice|libreoffice|conversion error|unsupported file format/i.test(base.message)
  ) {
    return new Error(
      `Failed to convert Office document (${ext}) via LiteParse: LibreOffice ("soffice") is required on the worker. Underlying error: ${base.message}`,
    );
  }
  return base;
}

function extractTablesFromBlocks(blocks: readonly LayoutBlock[] | undefined): DocumentTable[] {
  if (!blocks) return [];
  const out: DocumentTable[] = [];
  for (const block of blocks) {
    if (block.kind !== "table" && block.kind !== "grid_fallback") continue;
    const headers = block.header?.map((cell) => cell.text);
    const rows =
      block.rows?.map((row) => row.map((cell) => cell.text)) ??
      (block.lines ? block.lines.map((line) => line.split(/\s{2,}|\t/).filter(Boolean)) : []);
    if (!headers && rows.length === 0) continue;
    out.push({
      ...(headers && headers.length > 0 ? { headers } : {}),
      rows,
      ...(block.bbox ? { bbox: { x: block.bbox.x, y: block.bbox.y, w: block.bbox.width, h: block.bbox.height } } : {}),
    });
  }
  return out;
}

function renderTableMarkdown(table: DocumentTable): string {
  const headerCells = table.headers ?? table.rows[0];
  const bodyRows = table.headers ? table.rows : table.rows.slice(1);
  if (!headerCells || headerCells.length === 0) return "";
  const sep = headerCells.map(() => "---");
  const lines = [
    `| ${headerCells.join(" | ")} |`,
    `| ${sep.join(" | ")} |`,
    ...bodyRows.map((row) => `| ${row.join(" | ")} |`),
  ];
  return lines.join("\n");
}

function normaliseParseResult(raw: ParseResult): DocumentParseResult {
  const pages: DocumentPage[] = raw.pages.map((page, index) => {
    const tables = extractTablesFromBlocks(page.blocks);
    const textItems = page.textItems.map((item) => ({
      text: item.text,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      ...(item.fontName !== undefined ? { fontName: item.fontName } : {}),
      ...(item.fontSize !== undefined ? { fontSize: item.fontSize } : {}),
      ...(item.confidence !== undefined ? { confidence: item.confidence } : {}),
    }));
    const plainText = page.text || textItems.map((t) => t.text).join(" ");
    const tableMd = tables.map(renderTableMarkdown).filter(Boolean).join("\n\n");
    const fallbackMd = [plainText, tableMd].filter(Boolean).join("\n\n");
    const pageMarkdown =
      page.markdown && page.markdown.trim().length > 0
        ? page.markdown
        : raw.pages.length === 1 && raw.text.trim().length > 0
          ? raw.text
          : fallbackMd;

    return {
      pageNum: page.pageNum || index + 1,
      width: page.width,
      height: page.height,
      text: plainText,
      markdown: pageMarkdown,
      textItems,
      tables,
    };
  });

  const combinedText =
    pages
      .map((p) => p.text)
      .filter(Boolean)
      .join("\n\n") || raw.text;
  const combinedMarkdown = raw.text.trim().length > 0 ? raw.text : pages.map((p) => p.markdown).join("\n\n-----\n\n");

  return {
    totalPages: raw.totalPages,
    text: combinedText,
    markdown: combinedMarkdown,
    pages,
    provider: DOCUMENTS_LITEPARSE_PROVIDER_ID,
  };
}

/**
 * Creates a `DocumentsService` backed by `@llamaindex/liteparse` running out-of-process in a worker pool
 * with hard timeout enforcement (`SIGKILL` on expiry).
 */
export function createLiteParseDocumentsService(
  options: LiteParseDocumentsOptions = {},
): ManagedLiteParseDocumentsService {
  assertLocalOcrBackend(options.ocrBackend);

  const poolSize = Math.max(1, options.poolSize ?? 1);
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const defaultOcr = options.defaultOcr ?? false;
  const defaultLanguage = options.ocrLanguage ?? "en";

  const pools = new Map<string, LiteParse>();
  let helperParser: LiteParse | undefined;
  let disposed = false;

  function buildParser(config: {
    ocr: boolean;
    ocrLanguage: string;
    timeoutMs: number;
    maxPages?: number;
    targetPages?: string;
    usePool: boolean;
  }): LiteParse {
    return new LiteParse({
      outputFormat: "markdown",
      extractBlocks: true,
      quiet: true,
      ocrEnabled: config.ocr,
      ocrBackend: "tesseract",
      ocrLanguage: config.ocrLanguage,
      ...(options.tessdataPath !== undefined ? { tessdataPath: options.tessdataPath } : {}),
      ...(options.ocrServerUrl !== undefined ? { ocrServerUrl: options.ocrServerUrl } : {}),
      ...(config.maxPages !== undefined ? { maxPages: config.maxPages } : {}),
      ...(config.targetPages !== undefined ? { targetPages: config.targetPages } : {}),
      ...(config.usePool ? { poolSize, parseTimeoutMs: config.timeoutMs } : {}),
    });
  }

  function getCachedPool(ocr: boolean, ocrLanguage: string): LiteParse {
    const key = `${ocr ? "ocr" : "no-ocr"}:${ocrLanguage}`;
    let pool = pools.get(key);
    if (!pool) {
      pool = buildParser({ ocr, ocrLanguage, timeoutMs: defaultTimeoutMs, usePool: true });
      pools.set(key, pool);
    }
    return pool;
  }

  function getHelper(): LiteParse {
    if (!helperParser) {
      helperParser = buildParser({
        ocr: false,
        ocrLanguage: defaultLanguage,
        timeoutMs: defaultTimeoutMs,
        usePool: false,
      });
    }
    return helperParser;
  }

  return {
    providerId: DOCUMENTS_LITEPARSE_PROVIDER_ID,

    async parse(rawRequest: DocumentParseRequest): Promise<DocumentParseResult> {
      if (disposed) throw new Error("LiteParse documents service has been disposed");
      const req = DocumentParseRequestSchema.parse(rawRequest);
      assertDocumentCloudPolicy(Boolean(options.ocrServerUrl), req.policy);

      const ocr = req.ocr ?? defaultOcr;
      const ocrLanguage = req.ocrLanguage ?? defaultLanguage;
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const hasPerCallOverrides =
        timeoutMs !== defaultTimeoutMs || req.maxPages !== undefined || req.targetPages !== undefined;

      const adHocPool = hasPerCallOverrides
        ? buildParser({
            ocr,
            ocrLanguage,
            timeoutMs,
            ...(req.maxPages !== undefined ? { maxPages: req.maxPages } : {}),
            ...(req.targetPages !== undefined ? { targetPages: req.targetPages } : {}),
            usePool: true,
          })
        : undefined;
      const pool = adHocPool ?? getCachedPool(ocr, ocrLanguage);

      try {
        const result = await withTempSourcePath(req.source, (filePath) => pool.parse(filePath));
        return normaliseParseResult(result);
      } catch (err) {
        throw formatOfficeErrorIfApplicable(err, req.source);
      } finally {
        adHocPool?.close();
      }
    },

    async screenshot(rawRequest: DocumentScreenshotRequest): Promise<DocumentPageScreenshot[]> {
      if (disposed) throw new Error("LiteParse documents service has been disposed");
      const req = DocumentScreenshotRequestSchema.parse(rawRequest);
      assertDocumentCloudPolicy(Boolean(options.ocrServerUrl), req.policy);
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;

      const parser =
        req.dpi !== undefined
          ? new LiteParse({
              quiet: true,
              ocrEnabled: false,
              ocrBackend: "tesseract",
              dpi: req.dpi,
            })
          : getHelper();

      try {
        const shots = await withTempSourcePath(req.source, (filePath) =>
          withHardTimeout(parser.screenshot(filePath, req.pages), timeoutMs, "LiteParse screenshot"),
        );
        return shots.map((shot) => ({
          pageNum: shot.pageNum,
          width: shot.width,
          height: shot.height,
          pngBase64: shot.imageBuffer.toString("base64"),
        }));
      } catch (err) {
        throw formatOfficeErrorIfApplicable(err, req.source);
      }
    },

    async checkComplexity(rawRequest: DocumentComplexityRequest): Promise<DocumentComplexityResult> {
      if (disposed) throw new Error("LiteParse documents service has been disposed");
      const req = DocumentComplexityRequestSchema.parse(rawRequest);
      assertDocumentCloudPolicy(Boolean(options.ocrServerUrl), req.policy);
      const timeoutMs = req.timeoutMs ?? defaultTimeoutMs;
      const parser = getHelper();

      try {
        const pages = await withTempSourcePath(req.source, (filePath) =>
          withHardTimeout(parser.isComplex(filePath), timeoutMs, "LiteParse checkComplexity"),
        );
        return {
          needsOcr: pages.some((page) => page.needsOcr),
          pages: pages.map((page) => ({
            pageNumber: page.pageNumber,
            needsOcr: page.needsOcr,
            reasons: [...page.reasons],
            textLength: page.textLength,
            textCoverage: page.textCoverage,
            fullPageImage: page.fullPageImage,
            isGarbled: page.isGarbled,
          })),
        };
      } catch (err) {
        throw formatOfficeErrorIfApplicable(err, req.source);
      }
    },

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      for (const pool of pools.values()) {
        pool.close();
      }
      pools.clear();
      helperParser?.close();
      helperParser = undefined;
    },
  };
}

/** Standard plugin factory for `@taskwright/documents-liteparse` (ADR-003, ADR-006). */
export function createPlugin(context?: PluginFactoryContext<LiteParseDocumentsOptions>): DefinedPlugin {
  const parsed = LiteParsePluginOptionsSchema.parse(context?.options ?? {});
  const service = createLiteParseDocumentsService({
    poolSize: parsed.poolSize,
    timeoutMs: parsed.timeoutMs,
    defaultOcr: parsed.defaultOcr,
    ocrLanguage: parsed.ocrLanguage,
    ...(parsed.tessdataPath !== undefined ? { tessdataPath: parsed.tessdataPath } : {}),
    ...(parsed.ocrBackend !== undefined ? { ocrBackend: parsed.ocrBackend } : {}),
    ...(parsed.ocrServerUrl !== undefined ? { ocrServerUrl: parsed.ocrServerUrl } : {}),
  });
  return definePlugin({
    id: DOCUMENTS_LITEPARSE_PROVIDER_ID,
    version: "0.1.0",
    provides: {
      services: [
        defineService(DOCUMENTS_SERVICE, DOCUMENTS_CONTRACT_VERSION, {
          parse: (req: DocumentParseRequest) => service.parse(req),
          screenshot: (req: DocumentScreenshotRequest) => service.screenshot(req),
          checkComplexity: (req: DocumentComplexityRequest) => service.checkComplexity(req),
        }),
      ],
    },
    setup(ctx) {
      ctx.defer(() => service.dispose());
    },
  });
}

export default createPlugin();
