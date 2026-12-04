# `@taskwright/documents-liteparse`

Default local `documents` service provider for Taskwright (`PH1-T14`, `CAP-26`, `ADR-006`), wrapping [`@llamaindex/liteparse`](https://github.com/run-llama/liteparse) (Apache-2.0) behind the versioned `@taskwright/protocol` `DocumentsService` contract.

## Features

- **Local-first & out-of-process**: parses PDFs and images locally using LiteParse's persistent worker pool (`poolSize >= 1`) with hard `parseTimeoutMs` enforcement (`SIGKILL` on timeout), isolating the Taskwright runtime from malformed or adversarial documents.
- **Rich extraction**: extracts plain text, Markdown, structured tables, and positioned text items (`x`, `y`, `width`, `height`), renders PNG page screenshots, and runs cheap text-layer `checkComplexity()` checks before committing to OCR.
- **OCR backend policy**: uses local Tesseract when OCR is enabled; LiteParse's optional `ocria-nano-1` weights remain disabled until their separate licence is reviewed.
- **No cloud egress by default**: documents never leave the machine unless a cloud-backed provider is explicitly selected and permitted by flow policy (`policy: { allowCloud: true }`).

## Office formats (`.docx`, `.xlsx`, `.pptx`)

LiteParse delegates Office document conversion to **LibreOffice** (`soffice` on `PATH`) before parsing. Workers that process Office files must have LibreOffice installed:

- macOS: `brew install --cask libreoffice`
- Debian / Ubuntu: `sudo apt-get install -y libreoffice`

If `soffice` is absent when parsing an Office file, `@taskwright/documents-liteparse` fails fast with a diagnostic stating that LibreOffice is required on the worker.

## Usage

```json
{
  "plugins": ["@taskwright/documents-liteparse", "@taskwright/pack-documents"]
}
```

Or in TypeScript:

```ts
import { TaskwrightKernel } from "@taskwright/core";
import { createPlugin as liteparsePlugin } from "@taskwright/documents-liteparse";
import { createPlugin as documentsPackPlugin } from "@taskwright/pack-documents";

const kernel = new TaskwrightKernel();
await kernel.registerPlugin(liteparsePlugin({ options: { timeoutMs: 15_000 } }));
await kernel.registerPlugin(documentsPackPlugin());
```
