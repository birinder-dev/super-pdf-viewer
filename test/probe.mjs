// Probes the currently open viewer tab: state, search, text-layer alignment.
// Usage: node test/probe.mjs [out.png]
import { writeFile } from "node:fs/promises";

const PORT = process.env.CDP_PORT || 9333;
const BASE = `http://127.0.0.1:${PORT}`;
const outPng = process.argv[2] || "test/probe.png";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const list = await (await fetch(`${BASE}/json/list`)).json();
const viewer = list.find((t) => t.url.includes("/viewer/viewer.html"));
if (!viewer) {
  console.log("Viewer tab not open");
  process.exit(1);
}

const client = await connect(viewer.webSocketDebuggerUrl);
await client.send("Runtime.enable");
await client.send("Log.enable");
await client.send("Page.enable");

const evaluate = async (expression) => {
  const result = await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    console.log("EVAL ERROR:", JSON.stringify(result.exceptionDetails).slice(0, 500));
  }
  return result.result?.value;
};

await sleep(1500);

console.log(
  "STATE",
  JSON.stringify(
    await evaluate(`(() => {
      const page = document.querySelector('.page');
      const canvas = page?.querySelector('canvas');
      const span = document.querySelector('.textLayer span');
      const cs = span ? getComputedStyle(span) : null;
      return {
        pages: document.querySelectorAll('.page').length,
        rendered: document.querySelectorAll('.page canvas').length,
        pageCss: page ? [page.getBoundingClientRect().width, page.getBoundingClientRect().height] : null,
        canvasPx: canvas ? [canvas.width, canvas.height] : null,
        spanCount: document.querySelectorAll('.textLayer span').length,
        spanFont: cs?.fontSize,
        spanRect: span ? Object.fromEntries(['x','y','width','height'].map(k => [k, Math.round(span.getBoundingClientRect()[k])])) : null,
        pageRect: page ? Object.fromEntries(['x','y','width','height'].map(k => [k, Math.round(page.getBoundingClientRect()[k])])) : null,
        theme: document.documentElement.dataset.theme,
        zoom: document.getElementById('zoomLabel')?.textContent,
        links: document.querySelectorAll('.linkLayer a').length,
      };
    })()`),
    null,
    2,
  ),
);

// Search for the word used in the sample document.
console.log("SEARCH", JSON.stringify(await evaluate(`(async () => {
  document.getElementById('btnFind').click();
  const input = document.getElementById('findInput');
  input.value = 'isometric';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 1800));
  return {
    count: document.getElementById('findCount').textContent,
    results: document.querySelectorAll('.result').length,
    resultsTabHidden: document.getElementById('resultsTab').hidden,
    resultsCount: document.getElementById('resultsCount').textContent,
    highlights: CSS.highlights ? [...CSS.highlights.keys()] : [],
    activeResult: document.querySelector('.result.active')?.textContent,
  };
})()`), null, 2));

await sleep(600);
let shot = await client.send("Page.captureScreenshot", { format: "png" });
await writeFile("test/search.png", Buffer.from(shot.data, "base64"));

// Outline text boxes over the text layer to check alignment.
console.log("ALIGN", JSON.stringify(await evaluate(`(() => {
  const spans = [...document.querySelectorAll('.page .textLayer span')].slice(0, 40);
  spans.forEach(s => s.style.outline = '1px solid rgba(255,0,0,.75)');
  return spans.map(s => ({ text: s.textContent.slice(0, 30), rect: [Math.round(s.getBoundingClientRect().x), Math.round(s.getBoundingClientRect().y), Math.round(s.getBoundingClientRect().width), Math.round(s.getBoundingClientRect().height)], font: getComputedStyle(s).fontSize })).slice(0, 8);
})()`), null, 2));

await sleep(300);
shot = await client.send("Page.captureScreenshot", { format: "png" });
await writeFile(outPng, Buffer.from(shot.data, "base64"));
console.log(`screenshot -> ${outPng}`);

const warnings = client.events.filter(
  (e) => e.method === "Runtime.consoleAPICalled" || e.method === "Log.entryAdded" || e.method === "Runtime.exceptionThrown",
);
for (const event of warnings.slice(0, 20)) {
  const params = event.params;
  if (event.method === "Runtime.consoleAPICalled") {
    console.log("CONSOLE", params.type, params.args?.map((a) => a.value ?? a.description).join(" ").slice(0, 300));
  } else {
    console.log(event.method, JSON.stringify(params).slice(0, 300));
  }
}

client.ws.close();
process.exit(0);
