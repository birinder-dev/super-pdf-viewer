// Copies the pdf.js runtime files the extension needs into extension/vendor/pdfjs.
// Run with: npm run vendor
import { cp, mkdir, rm, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pdfjs-dist");
const dest = join(root, "extension", "vendor", "pdfjs");

const files = ["build/pdf.mjs", "build/pdf.worker.mjs", "LICENSE"];
const dirs = ["cmaps", "standard_fonts", "wasm", "iccs", "image_decoders"];

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });

for (const file of files) {
  const target = join(dest, file.replace("build/", ""));
  await mkdir(dirname(target), { recursive: true });
  await cp(join(src, file), target);
}

for (const dir of dirs) {
  await cp(join(src, dir), join(dest, dir), { recursive: true });
}

const { readdir } = await import("node:fs/promises");
async function size(path) {
  const s = await stat(path);
  if (s.isDirectory()) {
    let total = 0;
    for (const entry of await readdir(path)) total += await size(join(path, entry));
    return total;
  }
  return s.size;
}
const total = await size(dest);
console.log(`pdf.js vendored into extension/vendor/pdfjs (${(total / 1024 / 1024).toFixed(1)} MB)`);
