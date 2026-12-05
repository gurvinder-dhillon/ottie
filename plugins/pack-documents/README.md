# `@ottie-ai/pack-documents`

Document activity pack (`PH1-T14`, `CAP-26`, `ADR-006`) providing `pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr`, and `pdf.screenshot` on top of Ottie's replaceable `documents` service.

This package depends only on `@ottie-ai/protocol`: switching profiles from `@ottie-ai/documents-liteparse` to another `documents` provider (for example Docling, Unstructured, or a policy-permitted cloud parser) requires zero changes to flows.

## Activities

- **`pdf.parse`**: extracts text, Markdown, positioned text items, and tables from a PDF, image, or Office document.
- **`pdf.toMarkdown`**: parses a document and returns rendered Markdown (`{ markdown, totalPages, provider }`).
- **`pdf.needsOcr`**: runs a fast complexity check (`{ needsOcr, pages }`) to decide whether OCR is needed.
- **`pdf.screenshot`**: renders document pages to base64 PNGs (`{ screenshots }`).

## Usage

```ts
import { OttieKernel } from "@ottie-ai/core";
import { createPlugin as liteparsePlugin } from "@ottie-ai/documents-liteparse";
import { createPlugin as documentsPackPlugin } from "@ottie-ai/pack-documents";

const kernel = new OttieKernel();
await kernel.registerPlugin(liteparsePlugin());
await kernel.registerPlugin(documentsPackPlugin());

const markdown = await kernel.activities.run("pdf.toMarkdown", { path: "invoice.pdf" });
```
