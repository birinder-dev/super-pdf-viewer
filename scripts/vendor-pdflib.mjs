// Copies pdf-lib ESM bundle into extension/vendor/pdf-lib.
import { cp, mkdir, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pdf-lib");
const dest = join(root, "extension", "vendor", "pdf-lib");

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
await cp(join(src, "dist", "pdf-lib.esm.min.js"), join(dest, "pdf-lib.esm.min.js"));
await cp(join(src, "LICENSE.md"), join(dest, "LICENSE.md"));

console.log("pdf-lib vendored into extension/vendor/pdf-lib");
