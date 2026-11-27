// Minimal Chrome DevTools Protocol driver used for manual verification.
// Usage: node test/drive.mjs <url-to-open> [out.png]
import { writeFile } from "node:fs/promises";

const PORT = process.env.CDP_PORT || 9333;
const BASE = `http://127.0.0.1:${PORT}`;
const targetUrl = process.argv[2] || "about:blank";
const outPng = process.argv[3] || "test/shot.png";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function list() {
  return (await fetch(`${BASE}/json/list`)).json();
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    } else if (message.method) {
      events.push(message);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const messageId = ++id;
      pending.set(messageId, { resolve, reject });
      ws.send(JSON.stringify({ id: messageId, method, params }));
    });
  return { ws, send, events };
}

const targets = await list();
let page = targets.find((t) => t.type === "page" && t.url === "about:blank") ||
  targets.find((t) => t.type === "page");
if (!page) throw new Error("No page target");

const client = await connect(page.webSocketDebuggerUrl);
await client.send("Page.enable");
await client.send("Runtime.enable");
await client.send("Log.enable");
await client.send("Page.navigate", { url: targetUrl });
await sleep(5000);

const after = await list();
console.log("TARGETS AFTER NAVIGATION:");
for (const t of after) console.log(` ${t.type}  ${t.url.slice(0, 140)}`);

const viewer = after.find(
  (t) => t.type === "page" && t.url.includes("chrome-extension://") && t.url.includes("/viewer/"),
);

if (viewer) {
  const v = await connect(viewer.webSocketDebuggerUrl);
  await v.send("Page.enable");
  await v.send("Runtime.enable");
  await v.send("Log.enable");
  await v.send("Page.reload", { ignoreCache: true });
  await sleep(6000);

  const evaluate = async (expression) => {
    const result = await v.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    return result.result?.value;
  };

  console.log("\nVIEWER STATE:");
  console.log(
    JSON.stringify(
      await evaluate(`(() => {
        const page = document.querySelector('.page');
        const canvas = page?.querySelector('canvas');
        const span = document.querySelector('.textLayer span');
        const cs = span ? getComputedStyle(span) : null;
        return {
          hash: location.hash.slice(0, 120),
          bodyClass: document.body.className,
          title: document.getElementById('docTitle')?.textContent,
          sub: document.getElementById('docSub')?.textContent,
          pages: document.querySelectorAll('.page').length,
          rendered: document.querySelectorAll('.page canvas').length,
          pageWidth: page?.style.width,
          canvasPx: canvas ? [canvas.width, canvas.height] : null,
          spanFontSize: cs?.fontSize,
          spanText: span?.textContent,
          pageCount: document.getElementById('pageCount')?.textContent,
          zoom: document.getElementById('zoomLabel')?.textContent,
          thumbs: document.querySelectorAll('.thumb').length,
          outlineRows: document.querySelectorAll('.outline-row').length,
          errorVisible: !document.getElementById('error')?.hidden,
          errorMsg: document.getElementById('errorMsg')?.textContent,
        };
      })()`),
      null,
      2,
    ),
  );

  const shot = await v.send("Page.captureScreenshot", { format: "png" });
  await writeFile(outPng, Buffer.from(shot.data, "base64"));
  console.log(`screenshot -> ${outPng}`);

  const errors = v.events.filter(
    (e) => e.method === "Runtime.exceptionThrown" || e.method === "Log.entryAdded",
  );
  if (errors.length) {
    console.log("\nCONSOLE / EXCEPTIONS:");
    for (const e of errors.slice(0, 30)) {
      const detail = e.params.exceptionDetails || e.params.entry;
      console.log(" ", JSON.stringify(detail).slice(0, 400));
    }
  }
} else {
  console.log("No viewer target found.");
}

client.ws.close();
