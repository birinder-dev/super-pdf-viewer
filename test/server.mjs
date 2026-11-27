// Tiny static server used for manual testing.
// Usage: node test/server.mjs [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

const port = Number(process.argv[2] || 8124);
const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

const types = {
  ".html": "text/html; charset=utf-8",
  ".pdf": "application/pdf",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/noext") {
    const body = await readFile(join(root, "test", "sample.pdf"));
    res.writeHead(200, {
      "content-type": "application/pdf",
      "content-disposition": "inline",
      "cache-control": "no-store",
    });
    res.end(body);
    return;
  }
  if (pathname === "/") pathname = "/index.html";

  // Serve from the repo root first, then fall back to the test folder so
  // /index.html and /sample.pdf work without prefixing.
  const candidates = [join(root, pathname), join(root, "test", pathname)];
  for (const file of candidates) {
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": types[extname(file)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(body);
      return;
    } catch {
      /* try next */
    }
  }
  res.writeHead(404).end("not found");
}).listen(port, "127.0.0.1", () => console.log(`test server on http://127.0.0.1:${port}`));
