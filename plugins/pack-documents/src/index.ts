// SPDX-License-Identifier: Apache-2.0
// Document activity pack (`PH1-T14`, `CAP-26`, `ADR-006`): `pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr`,
// and `pdf.screenshot`. Depends solely on the `@taskwright/protocol` `documents` contract so switching providers
// (LiteParse -> Docling -> Unstructured -> policy-permitted cloud parser) requires zero flow changes.

import {
  DocumentComplexityResultSchema,
  DocumentPageScreenshotSchema,
  DocumentParseResultSchema,
  DocumentPolicySchema,
  DocumentSourceSchema,
  defineActivity,
  definePlugin,
  findDocumentsService,
  z,
} from "@taskwright/protocol";
import type {
  ActivityContext,
  DefinedPlugin,
  DocumentSource,
  DocumentsService,
  PluginFactoryContext,
} from "@taskwright/protocol";

const SourceOrPathFields = {
  source: DocumentSourceSchema.optional(),
  path: z.string().min(1).optional(),
  policy: DocumentPolicySchema.optional(),
  timeoutMs: z.number().int().positive().optional(),
};

function resolveSource(input: { source?: DocumentSource | undefined; path?: string | undefined }): DocumentSource {
  if (input.source) return input.source;
  if (input.path) return { path: input.path };
  throw new Error('Document activity input requires either "source" or "path"');
}

function requireDocumentsService(ctx: ActivityContext): DocumentsService {
  const service = findDocumentsService(ctx.services);
  if (!service) {
    throw new Error(
      'No "documents" service registered in the kernel; install a provider such as @taskwright/documents-liteparse',
    );
  }
  return service;
}

const ParseInputSchema = z.object({
  ...SourceOrPathFields,
  ocr: z.boolean().optional(),
  ocrLanguage: z.string().min(1).optional(),
  maxPages: z.number().int().positive().optional(),
  targetPages: z.string().min(1).optional(),
});

const ToMarkdownOutputSchema = z.object({
  markdown: z.string(),
  totalPages: z.number().int().nonnegative(),
  provider: z.string().min(1),
});

const NeedsOcrInputSchema = z.object({
  ...SourceOrPathFields,
});

const ScreenshotInputSchema = z.object({
  ...SourceOrPathFields,
  pages: z.array(z.number().int().positive()).optional(),
  dpi: z.number().int().positive().optional(),
});

const ScreenshotOutputSchema = z.object({
  screenshots: z.array(DocumentPageScreenshotSchema),
});

export const pdfParseActivity = defineActivity({
  id: "pdf.parse",
  description: "Parse a PDF, image, or Office document into text, Markdown, positioned items, and tables",
  input: ParseInputSchema,
  output: DocumentParseResultSchema,
  async run(input, ctx) {
    const docs = requireDocumentsService(ctx);
    return docs.parse({
      source: resolveSource(input),
      ...(input.ocr !== undefined ? { ocr: input.ocr } : {}),
      ...(input.ocrLanguage !== undefined ? { ocrLanguage: input.ocrLanguage } : {}),
      ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
      ...(input.targetPages !== undefined ? { targetPages: input.targetPages } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    });
  },
});

export const pdfToMarkdownActivity = defineActivity({
  id: "pdf.toMarkdown",
  description: "Convert a PDF, image, or Office document into rendered Markdown via the active documents service",
  input: ParseInputSchema,
  output: ToMarkdownOutputSchema,
  async run(input, ctx) {
    const docs = requireDocumentsService(ctx);
    const parsed = await docs.parse({
      source: resolveSource(input),
      ...(input.ocr !== undefined ? { ocr: input.ocr } : {}),
      ...(input.ocrLanguage !== undefined ? { ocrLanguage: input.ocrLanguage } : {}),
      ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
      ...(input.targetPages !== undefined ? { targetPages: input.targetPages } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    });
    return {
      markdown: parsed.markdown,
      totalPages: parsed.totalPages,
      provider: parsed.provider,
    };
  },
});

export const pdfNeedsOcrActivity = defineActivity({
  id: "pdf.needsOcr",
  description: "Run a fast complexity check on a document to determine whether OCR is required",
  input: NeedsOcrInputSchema,
  output: DocumentComplexityResultSchema,
  async run(input, ctx) {
    const docs = requireDocumentsService(ctx);
    return docs.checkComplexity({
      source: resolveSource(input),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    });
  },
});

export const pdfScreenshotActivity = defineActivity({
  id: "pdf.screenshot",
  description: "Render document pages as base64 PNG screenshots via the active documents service",
  input: ScreenshotInputSchema,
  output: ScreenshotOutputSchema,
  async run(input, ctx) {
    const docs = requireDocumentsService(ctx);
    const screenshots = await docs.screenshot({
      source: resolveSource(input),
      ...(input.pages !== undefined ? { pages: input.pages } : {}),
      ...(input.dpi !== undefined ? { dpi: input.dpi } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.policy !== undefined ? { policy: input.policy } : {}),
    });
    return { screenshots };
  },
});

/** Creates the document activity-pack plugin (`pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr`, `pdf.screenshot`). */
export function createDocumentsPackPlugin(): DefinedPlugin {
  return definePlugin({
    id: "pack-documents",
    version: "0.1.0",
    provides: {
      activities: [pdfParseActivity, pdfToMarkdownActivity, pdfNeedsOcrActivity, pdfScreenshotActivity],
    },
  });
}

/** Standard plugin factory for configured `@taskwright/pack-documents` loading (ADR-003, ADR-006). */
export function createPlugin(context?: PluginFactoryContext): DefinedPlugin {
  void context;
  return createDocumentsPackPlugin();
}

export default createPlugin();
