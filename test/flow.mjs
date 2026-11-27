// End-to-end checks: link interception, Back behaviour, content-type sniffing.
import { writeFile } from "node:fs/promises";

const PORT = process.env.CDP_PORT || 9333;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = "http://127.0.0.1:8124";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const messageId = ++id;
      pending.set(messageId, { resolve, reject });
      ws.send(JSON.stringify({ id: messageId, method, params }));
    });
  return { ws, send };
}

async function evaluate(client, expression) {
  const result = await client.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  return result.result?.value;
}

let targets = await list();
for (const target of targets.filter((t) => t.url.includes("/viewer/viewer.html"))) {
  await fetch(`${BASE}/json/close/${target.id}`);
}
await sleep(500);
targets = await list();
const page = targets.find((t) => t.type === "page" && !t.url.startsWith("chrome-extension://")) ||
  targets.find((t) => t.type === "page");
if (!page) throw new Error("no page target");
const client = await connect(page.webSocketDebuggerUrl);
await client.send("Page.enable");
await client.send("Runtime.enable");

await client.send("Page.navigate", { url: `${SITE}/index.html` });
await sleep(1200);
console.log("page url:", await evaluate(client, "location.href"));

await evaluate(client, "document.getElementById('pdf-link').click()");
await sleep(3500);
let current = (await list()).find(
  (t) => t.type === "page" && t.url.includes("viewer.html") && t.url.includes("sample.pdf"),
);
console.log("after link click ->", current?.url ?? "NO VIEWER");

if (current) {
  const viewer = await connect(current.webSocketDebuggerUrl);
  await viewer.send("Runtime.enable");
  await sleep(6000);
  console.log(
    "viewer doc:",
    await evaluate(
      viewer,
      "JSON.stringify({title:document.getElementById('docTitle').textContent,pages:document.querySelectorAll('.page').length,rendered:document.querySelectorAll('.page canvas').length,error:!document.getElementById('error').hidden,errorMsg:document.getElementById('errorMsg').textContent,bodyClass:document.body.className})",
    ),
  );
  await evaluate(viewer, "history.back()");
  await sleep(2500);
  const back = (await list()).find((t) => t.type === "page" && !t.url.startsWith("chrome-extension://"));
  console.log("after back ->", back?.url ?? "NONE");
  viewer.ws.close();
}

// Content-type based interception (URL has no .pdf extension).
await client.send("Page.navigate", { url: `${SITE}/noext` });
await sleep(3500);
current = (await list()).find((t) => t.type === "page" && t.url.includes("viewer.html"));
console.log("noext ->", current?.url ?? "NO VIEWER");
if (current) {
  const viewer = await connect(current.webSocketDebuggerUrl);
  await viewer.send("Runtime.enable");
  await sleep(2500);
  console.log(
    "noext doc:",
    await evaluate(
      viewer,
      "JSON.stringify({title:document.getElementById('docTitle').textContent,pages:document.querySelectorAll('.page').length,error:!document.getElementById('error').hidden})",
    ),
  );
  const shot = await viewer.send("Page.captureScreenshot", { format: "png" });
  await writeFile("test/noext.png", Buffer.from(shot.data, "base64"));
  viewer.ws.close();
}

client.ws.close();
process.exit(0);
