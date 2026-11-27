import { PDFDocument, rgb } from "../vendor/pdf-lib/pdf-lib.esm.min.js";

/**
 * Builds a new PDF from `pageOrder`, where each entry is either a 1-based
 * original page number or `{ type: "black", w, h }`.
 */
export async function buildEditedPdfBytes(sourceBytes, pageOrder) {
  const outDoc = await PDFDocument.create();
  const numericEntries = pageOrder.filter((entry) => typeof entry === "number");
  let copiedMap = new Map();

  if (numericEntries.length > 0) {
    const srcDoc = await PDFDocument.load(sourceBytes, { ignoreEncryption: true });
    const uniqueNums = [...new Set(numericEntries)];
    const copiedPages = await outDoc.copyPages(
      srcDoc,
      uniqueNums.map((n) => n - 1),
    );
    uniqueNums.forEach((num, idx) => copiedMap.set(num, copiedPages[idx]));
  }

  for (const entry of pageOrder) {
    if (typeof entry === "number") {
      outDoc.addPage(copiedMap.get(entry));
    } else if (entry && entry.type === "black") {
      const w = entry.w || 612;
      const h = entry.h || 792;
      const page = outDoc.addPage([w, h]);
      page.drawRectangle({ x: 0, y: 0, width: w, height: h, color: rgb(0, 0, 0) });
    }
  }
  return await outDoc.save();
}

/**
 * Creates a standalone 1-page solid black PDF with the given dimensions.
 */
export async function createBlackPageBytes(width = 612, height = 792) {
  const outDoc = await PDFDocument.create();
  const page = outDoc.addPage([width, height]);
  page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(0, 0, 0) });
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
 * Triggers a browser Save As download for the given PDF bytes.
 * Returns true if the download started, or false if the user canceled Save As.
 */
export async function triggerPdfDownload(bytes, filename) {
  const safeName = filename && filename.toLowerCase().endsWith(".pdf")
    ? filename
    : `${filename || "document"}.pdf`;
  const cleanName = safeName.replace(/[<>:"/\\|?*]+/g, "_");
  const blob = new Blob([bytes], { type: "application/pdf" });
  const objectUrl = URL.createObjectURL(blob);

  if (typeof chrome !== "undefined" && chrome.downloads?.download) {
    try {
      await chrome.downloads.download({
        url: objectUrl,
        filename: cleanName,
        saveAs: true,
      });
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      return true;
    } catch (error) {
      URL.revokeObjectURL(objectUrl);
      if (/cancel/i.test(error?.message || "")) {
        return false;
      }
    }
  }

  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = cleanName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 15000);
  return true;
}
