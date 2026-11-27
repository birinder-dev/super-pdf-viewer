import { PDFDocument } from "../vendor/pdf-lib/pdf-lib.esm.min.js";

/**
 * Builds a new PDF containing only the specified 1-based original page numbers in order.
 */
export async function buildEditedPdfBytes(sourceBytes, keptOriginalPageNumbers) {
  const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  const indices = keptOriginalPageNumbers.map((n) => n - 1);
  const copiedPages = await outDoc.copyPages(srcDoc, indices);
  for (const page of copiedPages) {
    outDoc.addPage(page);
  }
  return await outDoc.save();
}

/**
 * Extracts a single 1-based page from `sourceBytes` into a standalone PDF.
 */
export async function extractSinglePageBytes(sourceBytes, pageNumber1Based) {
  return buildEditedPdfBytes(sourceBytes, [pageNumber1Based]);
}

/**
 * Merges an ordered list of `{ bytes }` PDF items into a single PDF.
 */
export async function mergePdfItems(items) {
  const outDoc = await PDFDocument.create();
  for (const item of items) {
    const srcDoc = await PDFDocument.load(item.bytes, { ignoreEncryption: true });
    const indices = srcDoc.getPageIndices();
    const copiedPages = await outDoc.copyPages(srcDoc, indices);
    for (const page of copiedPages) {
      outDoc.addPage(page);
    }
  }
  return await outDoc.save();
}

/**
 * Returns the number of pages in the given PDF bytes.
 */
export async function getPdfPageCount(bytes) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  return doc.getPageCount();
}

/**
 * Triggers a browser download for the given PDF bytes.
 */
export function triggerPdfDownload(bytes, filename) {
  const safeName = filename && filename.toLowerCase().endsWith(".pdf")
    ? filename
    : `${filename || "document"}.pdf`;
  const blob = new Blob([bytes], { type: "application/pdf" });
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = safeName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15000);
}
