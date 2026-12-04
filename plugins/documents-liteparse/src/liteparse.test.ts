import { describe, expect, it } from "vitest";
import { ParseTimeoutError } from "@llamaindex/liteparse";
import { assertDocumentCloudPolicy } from "@taskwright/protocol";
import {
  buildDocxFixture,
  buildTablePdfFixture,
  buildTextPdfFixture,
  createLiteParseDocumentsService,
  isLibreOfficeAvailable,
  runDocumentsContractSuite,
} from "./index.js";

describe("@taskwright/documents-liteparse (PH1-T14)", () => {
  it("passes the documents contract suite on fixture PDFs, tables, scanned PNG, Office file, and malformed PDF", async () => {
    const service = createLiteParseDocumentsService({ poolSize: 1, timeoutMs: 30_000 });
    const invoicePdf = buildTextPdfFixture([
      ["INVOICE INV-1001", "Vendor: Acme Corp", "Total: 245.00 USD"],
      ["Page two", "Notes: Net 30"],
    ]);
    const tablePdf = buildTablePdfFixture([
      ["Item", "Qty", "Price"],
      ["Widget", "3", "12.50"],
      ["Gadget", "2", "20.00"],
    ]);

    try {
      // Render page 1 of invoice.pdf to PNG so we have a deterministic scanned-image fixture without binaries in git.
      const [shot] = await service.screenshot({
        source: { bytesBase64: Buffer.from(invoicePdf).toString("base64"), filename: "invoice.pdf" },
        pages: [1],
      });
      const scannedPng = shot ? Buffer.from(shot.pngBase64, "base64") : undefined;
      const officeDocx = buildDocxFixture("Quarterly Reconciliation Report");
      const officeSupported = isLibreOfficeAvailable();

      await runDocumentsContractSuite(service, {
        invoicePdf,
        tablePdf,
        ...(scannedPng !== undefined ? { scannedPng } : {}),
        officeDocx,
        officeSupported,
        malformedPdf: Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\ngarbage\x00\x01\x02"),
      });

      // Verify Office file failure gives an explicit LibreOffice diagnostic when soffice is absent.
      if (!officeSupported) {
        await expect(
          service.parse({
            source: { bytesBase64: Buffer.from(officeDocx).toString("base64"), filename: "memo.docx" },
            ocr: false,
          }),
        ).rejects.toThrow(/LibreOffice/i);
      }

      // Verify OCR extracts text from the rendered scanned PNG when local Tesseract is enabled.
      if (scannedPng) {
        const ocrResult = await service.parse({
          source: { bytesBase64: scannedPng.toString("base64"), filename: "scan.png" },
          ocr: true,
        });
        expect(ocrResult.text).toContain("INV-1001");
      }
    } finally {
      await service.dispose();
    }
  }, 60_000);

  it("enforces hard out-of-process timeouts and keeps OCRia-nano-1 disabled", async () => {
    expect(() => createLiteParseDocumentsService({ ocrBackend: "ocria-nano" })).toThrow(/licence/i);

    const service = createLiteParseDocumentsService({ poolSize: 1, timeoutMs: 30_000 });
    const invoicePdf = buildTextPdfFixture([["INVOICE INV-TIMEOUT", "Total: 10.00"]]);
    try {
      await expect(
        service.parse({
          source: { bytesBase64: Buffer.from(invoicePdf).toString("base64"), filename: "slow.pdf" },
          ocr: false,
          timeoutMs: 1,
        }),
      ).rejects.toBeInstanceOf(ParseTimeoutError);
    } finally {
      await service.dispose();
    }
  }, 30_000);

  it("blocks cloud document egress unless flow policy explicitly sets allowCloud: true", async () => {
    expect(() => assertDocumentCloudPolicy(true)).toThrow(/blocked by policy/i);
    expect(() => assertDocumentCloudPolicy(true, { allowCloud: false })).toThrow(/blocked by policy/i);
    expect(() => assertDocumentCloudPolicy(true, { allowCloud: true })).not.toThrow();
    expect(() => assertDocumentCloudPolicy(false)).not.toThrow();

    // Configuring an external ocrServerUrl acts as cloud egress and stays blocked without allowCloud.
    const cloudOcrService = createLiteParseDocumentsService({ ocrServerUrl: "https://ocr.example.com" });
    try {
      await expect(
        cloudOcrService.parse({
          source: { path: "/nonexistent.pdf" },
        }),
      ).rejects.toThrow(/blocked by policy/i);
    } finally {
      await cloudOcrService.dispose();
    }
  });
});
