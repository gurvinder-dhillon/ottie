// SPDX-License-Identifier: Apache-2.0
// The `documents` service contract (ADR-006, CAP-26, PH1-T14): parse PDFs, Office files and images into text,
// Markdown, tables and positioned text; render page screenshots; and run a cheap complexity / OCR check.
// JSON in and JSON out so in-process adapters (LiteParse) and out-of-process / Python providers (Docling,
// Unstructured) share one contract. Cloud parsers are never a default: they require explicit policy opt-in.

import { z } from "zod";
import type { ServiceLookup } from "./services.js";
import { RectSchema } from "./ui.js";

export const DOCUMENTS_SERVICE = "documents";
/** 0.x: may still change before the public alpha. */
export const DOCUMENTS_CONTRACT_VERSION = "0.1.0";

/** Governs whether a document may leave the local machine (for example to a cloud parser). */
export const DocumentPolicySchema = z.object({
  /** Must be explicitly `true` before any cloud document parser may send document bytes off-machine. */
  allowCloud: z.boolean().default(false),
});
export type DocumentPolicy = z.infer<typeof DocumentPolicySchema>;

/** Enforces that cloud document parsers are never used unless the flow's policy explicitly permits egress. */
export function assertDocumentCloudPolicy(isCloud: boolean, policy?: { readonly allowCloud?: boolean }): void {
  if (isCloud && policy?.allowCloud !== true) {
    throw new Error(
      "Cloud document parser blocked by policy: documents may not leave this machine unless policy.allowCloud is explicitly true",
    );
  }
}

export const DocumentSourceSchema = z.union([
  z.object({
    /** Local file path to parse (PDF, image, or Office document). */
    path: z.string().min(1),
  }),
  z.object({
    /** Base64-encoded document bytes (JSON-safe for stdio plugins and Python SDK). */
    bytesBase64: z.string().min(1),
    /** Optional filename hint (e.g. `invoice.pdf` or `scan.png`) used to detect format. */
    filename: z.string().min(1).optional(),
  }),
]);
export type DocumentSource = z.infer<typeof DocumentSourceSchema>;

export const DocumentTextItemSchema = z.object({
  text: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  fontName: z.string().optional(),
  fontSize: z.number().optional(),
  confidence: z.number().optional(),
});
export type DocumentTextItem = z.infer<typeof DocumentTextItemSchema>;

export const DocumentTableSchema = z.object({
  headers: z.array(z.string()).optional(),
  rows: z.array(z.array(z.string())),
  bbox: RectSchema.optional(),
});
export type DocumentTable = z.infer<typeof DocumentTableSchema>;

export const DocumentPageSchema = z.object({
  pageNum: z.number().int().positive(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
  text: z.string(),
  markdown: z.string(),
  textItems: z.array(DocumentTextItemSchema),
  tables: z.array(DocumentTableSchema),
});
export type DocumentPage = z.infer<typeof DocumentPageSchema>;

export const DocumentParseRequestSchema = z.object({
  source: DocumentSourceSchema,
  /** Run OCR on scanned/text-sparse pages (default: provider default, local Tesseract). */
  ocr: z.boolean().optional(),
  /** OCR language code (default: `"en"`). */
  ocrLanguage: z.string().min(1).optional(),
  /** Maximum number of pages to parse. */
  maxPages: z.number().int().positive().optional(),
  /** 1-indexed page ranges, e.g. `"1-3,5"`. */
  targetPages: z.string().min(1).optional(),
  /** Hard per-parse timeout in milliseconds. */
  timeoutMs: z.number().int().positive().optional(),
  /** Document egress policy (cloud parsers require `allowCloud: true`). */
  policy: DocumentPolicySchema.optional(),
});
export type DocumentParseRequest = z.infer<typeof DocumentParseRequestSchema>;

export const DocumentParseResultSchema = z.object({
  totalPages: z.number().int().nonnegative(),
  text: z.string(),
  markdown: z.string(),
  pages: z.array(DocumentPageSchema),
  /** Provider identifier that produced this result (e.g. `"documents-liteparse"`). */
  provider: z.string().min(1),
});
export type DocumentParseResult = z.infer<typeof DocumentParseResultSchema>;

export const DocumentScreenshotRequestSchema = z.object({
  source: DocumentSourceSchema,
  /** 1-indexed page numbers to render (default: all pages). */
  pages: z.array(z.number().int().positive()).optional(),
  /** Rendering resolution in DPI. */
  dpi: z.number().int().positive().optional(),
  /** Hard timeout in milliseconds. */
  timeoutMs: z.number().int().positive().optional(),
  policy: DocumentPolicySchema.optional(),
});
export type DocumentScreenshotRequest = z.infer<typeof DocumentScreenshotRequestSchema>;

export const DocumentPageScreenshotSchema = z.object({
  pageNum: z.number().int().positive(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
  /** PNG image encoded as base64. */
  pngBase64: z.string().min(1),
});
export type DocumentPageScreenshot = z.infer<typeof DocumentPageScreenshotSchema>;

export const DocumentComplexityRequestSchema = z.object({
  source: DocumentSourceSchema,
  timeoutMs: z.number().int().positive().optional(),
  policy: DocumentPolicySchema.optional(),
});
export type DocumentComplexityRequest = z.infer<typeof DocumentComplexityRequestSchema>;

export const DocumentPageComplexitySchema = z.object({
  pageNumber: z.number().int().positive(),
  needsOcr: z.boolean(),
  reasons: z.array(z.string()),
  textLength: z.number().int().nonnegative(),
  textCoverage: z.number().nonnegative(),
  fullPageImage: z.boolean(),
  isGarbled: z.boolean(),
});
export type DocumentPageComplexity = z.infer<typeof DocumentPageComplexitySchema>;

export const DocumentComplexityResultSchema = z.object({
  needsOcr: z.boolean(),
  pages: z.array(DocumentPageComplexitySchema),
});
export type DocumentComplexityResult = z.infer<typeof DocumentComplexityResultSchema>;

export interface DocumentsService {
  parse(request: DocumentParseRequest): Promise<DocumentParseResult>;
  screenshot(request: DocumentScreenshotRequest): Promise<DocumentPageScreenshot[]>;
  checkComplexity(request: DocumentComplexityRequest): Promise<DocumentComplexityResult>;
}

/** The loaded `documents` service, if any. */
export function findDocumentsService(services: ServiceLookup): DocumentsService | undefined {
  if (!services.has(DOCUMENTS_SERVICE)) return undefined;
  return services.get(DOCUMENTS_SERVICE, {
    contract: `^${DOCUMENTS_CONTRACT_VERSION}`,
  }) as unknown as DocumentsService;
}
