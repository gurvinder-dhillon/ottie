# `@taskwright/pack-documents`

Document activity pack (`PH1-T14`, `CAP-26`, `ADR-006`) providing `pdf.parse`, `pdf.toMarkdown`, `pdf.needsOcr`, and `pdf.screenshot` on top of Taskwright's replaceable `documents` service.

This package depends only on `@taskwright/protocol`: switching profiles from `@taskwright/documents-liteparse` to another `documents` provider (for example Docling, Unstructured, or a policy-permitted cloud parser) requires zero changes to flows.

## Activities

- **`pdf.parse`**: extracts text, Markdown, positioned text items, and tables from a PDF, image, or Office document.
- **`pdf.toMarkdown`**: parses a document and returns rendered Markdown (`{ markdown, totalPages, provider }`).
- **`pdf.needsOcr`**: runs a fast complexity check (`{ needsOcr, pages }`) to decide whether OCR is needed.
- **`pdf.screenshot`**: renders document pages to base64 PNGs (`{ screenshots }`).

## Usage

```ts
import { TaskwrightKernel } from "@taskwright/core";
import { createPlugin as liteparsePlugin } from "@taskwright/documents-liteparse";
import { createPlugin as documentsPackPlugin } from "@taskwright/pack-documents";

const kernel = new TaskwrightKernel();
await kernel.registerPlugin(liteparsePlugin());
await kernel.registerPlugin(documentsPackPlugin());

const markdown = await kernel.activities.run("pdf.toMarkdown", { path: "invoice.pdf" });
```
