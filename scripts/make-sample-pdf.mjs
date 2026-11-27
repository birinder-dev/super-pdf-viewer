// Builds a small multi-page PDF used for manual testing.
// Run with: npm run sample  ->  test/sample.pdf
import { mkdir, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "test");

const pages = [
  {
    title: "Super PDF Viewer",
    lines: [
      "A custom PDF reader that lives in your browser tab.",
      "",
      "This sample document exists to test scrolling, zooming,",
      "text selection, search, thumbnails and the outline.",
      "",
      "Try searching for the word \"isometric\" to see search",
      "highlighting in action.",
    ],
  },
  {
    title: "Chapter 1 - Rendering",
    lines: [
      "PDF pages are drawn to a canvas at device pixel ratio,",
      "which keeps text and vector art crisp on high density",
      "displays.",
      "",
      "The isometric projection of the page grid is purely",
      "decorative and lives in the reader chrome, not the file.",
      "",
      "Scroll on. Pages render lazily as they approach the",
      "viewport, and far away pages are released to keep memory",
      "usage flat.",
    ],
  },
  {
    title: "Chapter 2 - Text and Search",
    lines: [
      "Each page also gets an invisible text layer positioned",
      "exactly over the canvas. That layer powers selection,",
      "copy and the isometric search highlight you can see when",
      "you use Ctrl+F.",
      "",
      "Search runs over the document text in the worker, so it",
      "stays responsive even on long documents.",
    ],
  },
  {
    title: "Chapter 3 - Navigation",
    lines: [
      "Thumbnails, the outline panel and the page box all jump",
      "to the same place, and the reader remembers where you",
      "stopped for every document you open.",
      "",
      "Keyboard: arrows scroll, + and - zoom, Ctrl+F searches,",
      "Ctrl+O opens a file.",
    ],
  },
  {
    title: "Chapter 4 - Custom Features",
    lines: [
      "This is the base everything else gets built on.",
      "",
      "Annotations, signatures, an isometric page minimap and",
      "whatever else you want can be layered on top of the same",
      "page model without touching the PDF itself.",
    ],
  },
];

const enc = (s) =>
  s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

function contentStream(page, index) {
  const out = [];
  out.push("BT");
  out.push("/F1 26 Tf");
  out.push("72 700 Td");
  out.push(`(${enc(page.title)}) Tj`);
  out.push("ET");
  out.push("0.35 0.35 0.35 rg");
  out.push("72 660 m 523 660 l 523 658 l 72 658 l f");
  out.push("0 0 0 rg");
  out.push("BT");
  out.push("/F1 12 Tf");
  out.push("16 TL");
  out.push("72 630 Td");
  for (const line of page.lines) {
    out.push(`(${enc(line)}) Tj T*`);
  }
  out.push("ET");
  out.push("BT");
  out.push("/F1 9 Tf");
  out.push("0.5 0.5 0.5 rg");
  out.push("72 60 Td");
  out.push(`(Page ${index + 1} of ${pages.length}) Tj`);
  out.push("ET");
  return out.join("\n");
}

const objects = [];
const pageIds = pages.map((_, i) => 4 + i * 2);

objects[1] = "<< /Type /Catalog /Pages 2 0 R /Outlines 3 0 R >>";
objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
const outlineItems = pages.map((_, i) => `${4 + pages.length * 2 + i} 0 R`).join(" ");
objects[3] = `<< /Type /Outlines /First ${4 + pages.length * 2} 0 R /Last ${4 + pages.length * 2 + pages.length - 1} 0 R /Count ${pages.length} >>`;

pages.forEach((page, i) => {
  const pageId = pageIds[i];
  const contentId = pageId + 1;
  objects[pageId] =
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
    `/Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> ` +
    `/Contents ${contentId} 0 R >>`;
  const stream = contentStream(page, i);
  objects[contentId] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
});

pages.forEach((page, i) => {
  const id = 4 + pages.length * 2 + i;
  const parent = 3;
  const prev = i > 0 ? ` /Prev ${id - 1} 0 R` : "";
  const next = i < pages.length - 1 ? ` /Next ${id + 1} 0 R` : "";
  objects[id] =
    `<< /Title (${enc(page.title)}) /Parent ${parent} 0 R${prev}${next} /Dest [${pageIds[i]} 0 R /XYZ 0 842 0] >>`;
});

let pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
const offsets = [0];
for (let i = 1; i < objects.length; i++) {
  offsets[i] = Buffer.byteLength(pdf, "latin1");
  pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
}
const xrefOffset = Buffer.byteLength(pdf, "latin1");
const count = objects.length;
pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
for (let i = 1; i < count; i++) {
  pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
}
pdf += `trailer\n<< /Size ${count} /Root 1 0 R /Info ${4 + pages.length * 2 + pages.length} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

// Info object (title) needs to exist; append as a final object and rebuild xref.
objects.push("<< /Title (Super PDF Viewer Sample) /Author (Super PDF Viewer) >>");
// Rebuild with the extra object included.
pdf = "%PDF-1.7\n%\xE2\xE3\xCF\xD3\n";
const offsets2 = [0];
for (let i = 1; i < objects.length; i++) {
  offsets2[i] = Buffer.byteLength(pdf, "latin1");
  pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`;
}
const xref2 = Buffer.byteLength(pdf, "latin1");
const count2 = objects.length;
pdf += `xref\n0 ${count2}\n0000000000 65535 f \n`;
for (let i = 1; i < count2; i++) {
  pdf += `${String(offsets2[i]).padStart(10, "0")} 00000 n \n`;
}
const infoId = objects.length - 1;
pdf += `trailer\n<< /Size ${count2} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref2}\n%%EOF\n`;

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, "sample.pdf"), Buffer.from(pdf, "latin1"));
console.log(`test/sample.pdf written (${pages.length} pages)`);
