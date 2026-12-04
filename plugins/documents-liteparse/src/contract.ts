// SPDX-License-Identifier: Apache-2.0
// Reusable conformance helpers for any `DocumentsService` provider (`@taskwright/documents-liteparse`,
// Docling, Unstructured, or custom plugins).

import { deflateRawSync } from "node:zlib";
import {
  DocumentComplexityResultSchema,
  DocumentPageScreenshotSchema,
  DocumentParseResultSchema,
} from "@taskwright/protocol";
import type { DocumentsService } from "@taskwright/protocol";

export interface DocumentsContractFixtures {
  /** Valid born-digital invoice/multi-page PDF bytes. */
  readonly invoicePdf: Uint8Array;
  /** Valid PDF bytes containing a ruled table (`Item | Qty | Price`). */
  readonly tablePdf: Uint8Array;
  /** Valid PNG bytes representing a scanned page with text (`INVOICE INV-1001`). */
  readonly scannedPng?: Uint8Array;
  /** Valid minimal Office `.docx` bytes. */
  readonly officeDocx?: Uint8Array;
  /** Whether Office conversion tools (e.g. LibreOffice) are available on this worker. */
  readonly officeSupported?: boolean;
  /** Malformed / truncated PDF bytes that must fail cleanly without crashing the provider. */
  readonly malformedPdf: Uint8Array;
}

/** Builds a minimal valid uncompressed PDF containing the supplied lines per page. */
export function buildTextPdfFixture(pages: readonly (readonly string[])[]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("");
  const fontObj = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: string[] = [];

  for (const lines of pages) {
    const escaped = lines.map((line) => `(${line.replace(/[()\\]/g, "\\$&")}) Tj T*`).join(" ");
    const stream = `BT /F1 14 Tf 72 720 Td 18 TL ${escaped} ET`;
    const contentObj = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const pageObj = add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObj} 0 R /Resources << /Font << /F1 ${fontObj} 0 R >> >> >>`,
    );
    kids.push(`${pageObj} 0 R`);
  }

  objects[1] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${objects[i] ?? ""}\nendobj\n`;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    out += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** Builds a minimal PDF containing a ruled table of rows and columns. */
export function buildTablePdfFixture(rows: readonly (readonly string[])[]): Uint8Array {
  const cols = rows[0]?.length ?? 0;
  const x0 = 72;
  const y0 = 700;
  const cw = 120;
  const rh = 24;
  let stream = "0.5 w\n";
  for (let r = 0; r <= rows.length; r++) {
    stream += `${x0} ${y0 - r * rh} m ${x0 + cw * cols} ${y0 - r * rh} l S\n`;
  }
  for (let c = 0; c <= cols; c++) {
    stream += `${x0 + cw * c} ${y0} m ${x0 + cw * c} ${y0 - rows.length * rh} l S\n`;
  }
  rows.forEach((row, ri) => {
    row.forEach((cell, ci) => {
      const safe = cell.replace(/[()\\]/g, "\\$&");
      stream += `BT /F1 12 Tf ${x0 + cw * ci + 6} ${y0 - ri * rh - 16} Td (${safe}) Tj ET\n`;
    });
  });

  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add("<< /Type /Pages /Kids [4 0 R] /Count 1 >>");
  const fontObj = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 ${fontObj} 0 R >> >> >>`,
  );
  add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${objects[i] ?? ""}\nendobj\n`;
  }
  const xrefOffset = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    out += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** Builds a valid minimal Office `.docx` archive containing a single paragraph of text. */
export function buildDocxFixture(paragraphText: string): Uint8Array {
  const esc = paragraphText.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const entries: Array<{ name: string; content: Buffer }> = [
    {
      name: "[Content_Types].xml",
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
          "</Types>",
        "utf8",
      ),
    },
    {
      name: "_rels/.rels",
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
          "</Relationships>",
        "utf8",
      ),
    },
    {
      name: "word/document.xml",
      content: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?>' +
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
          `<w:body><w:p><w:r><w:t>${esc}</w:t></w:r></w:p></w:body></w:document>`,
        "utf8",
      ),
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.content);
    const crc = crc32(entry.content);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(`Documents contract violation: ${message}`);
}

/**
 * Runs the `DocumentsService` contract checks against any provider implementation.
 * Verifies PDF parsing, positioned text, Markdown, table extraction, complexity checks,
 * PNG screenshots, optional OCR/Office handling, and malformed-PDF fault isolation.
 */
export async function runDocumentsContractSuite(
  service: DocumentsService,
  fixtures: DocumentsContractFixtures,
): Promise<void> {
  // 1. Multi-page PDF parsing: text, markdown, positioned items.
  const invoiceSource = { bytesBase64: Buffer.from(fixtures.invoicePdf).toString("base64"), filename: "invoice.pdf" };
  const parsed = DocumentParseResultSchema.parse(await service.parse({ source: invoiceSource, ocr: false }));
  assert(parsed.totalPages >= 2, `expected >= 2 pages, got ${parsed.totalPages}`);
  assert(parsed.text.includes("INV-1001"), "expected parsed text to include INV-1001");
  assert(parsed.markdown.includes("INV-1001"), "expected parsed markdown to include INV-1001");
  const firstItem = parsed.pages[0]?.textItems[0];
  assert(Boolean(firstItem && firstItem.width > 0 && firstItem.height > 0), "expected positioned textItems with bbox");

  // 2. Table extraction from PDF.
  const tableSource = { bytesBase64: Buffer.from(fixtures.tablePdf).toString("base64"), filename: "table.pdf" };
  const tableParsed = DocumentParseResultSchema.parse(await service.parse({ source: tableSource, ocr: false }));
  const tables = tableParsed.pages.flatMap((p) => p.tables);
  assert(tables.length >= 1, "expected at least one extracted table");
  assert(
    tables.some((t) => JSON.stringify(t.rows).includes("Widget") || JSON.stringify(t.headers ?? []).includes("Item")),
    "expected table contents to include fixture cells",
  );

  // 3. Page screenshots return valid PNGs.
  const shots = await service.screenshot({ source: invoiceSource, pages: [1] });
  assert(shots.length === 1, `expected 1 screenshot for page [1], got ${shots.length}`);
  const shot = DocumentPageScreenshotSchema.parse(shots[0]);
  const pngBytes = Buffer.from(shot.pngBase64, "base64");
  assert(
    pngBytes[0] === 0x89 && pngBytes[1] === 0x50 && pngBytes[2] === 0x4e && pngBytes[3] === 0x47,
    "expected PNG magic header in screenshot",
  );

  // 4. Complexity / OCR check.
  const complexity = DocumentComplexityResultSchema.parse(await service.checkComplexity({ source: invoiceSource }));
  assert(complexity.pages.length >= 1, "expected complexity check to return page entries");

  if (fixtures.scannedPng) {
    const scanSource = { bytesBase64: Buffer.from(fixtures.scannedPng).toString("base64"), filename: "scan.png" };
    const scanComplex = DocumentComplexityResultSchema.parse(await service.checkComplexity({ source: scanSource }));
    assert(scanComplex.needsOcr === true, "expected scanned PNG checkComplexity to report needsOcr=true");
  }

  // 5. Office file handling (when supported on worker).
  if (fixtures.officeDocx && fixtures.officeSupported) {
    const officeSource = { bytesBase64: Buffer.from(fixtures.officeDocx).toString("base64"), filename: "memo.docx" };
    const officeParsed = DocumentParseResultSchema.parse(await service.parse({ source: officeSource, ocr: false }));
    assert(officeParsed.text.length > 0, "expected parsed Office document to yield text");
  }

  // 6. Malformed PDF fails cleanly without crashing or wedging subsequent parses.
  const badSource = { bytesBase64: Buffer.from(fixtures.malformedPdf).toString("base64"), filename: "bad.pdf" };
  let failed = false;
  try {
    await service.parse({ source: badSource, ocr: false });
  } catch {
    failed = true;
  }
  assert(failed, "expected malformed PDF to throw cleanly");

  const recovered = DocumentParseResultSchema.parse(await service.parse({ source: invoiceSource, ocr: false }));
  assert(recovered.text.includes("INV-1001"), "expected provider to remain healthy after malformed PDF");
}
