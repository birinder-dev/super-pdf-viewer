// Evaluate an expression in a Chrome target matching a URL substring.
// Usage: node test/eval.mjs <url-substring> "<expression>"
const PORT = process.env.CDP_PORT || 9333;
const BASE = `http://127.0.0.1:${PORT}`;
const needle = process.argv[2] || "service_worker";
const expression = process.argv[3] || "1";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const list = await (await fetch(`${BASE}/json/list`)).json();
const target = list.find((t) => t.url.includes(needle) || t.title.includes(needle));
if (!target) {
  console.log("No target matching", needle);
  for (const t of list) console.log(` ${t.type}  ${t.url.slice(0, 120)}`);
  process.exit(1);
}
const client = await connect(target.webSocketDebuggerUrl);
await client.send("Runtime.enable");
const result = await client.send("Runtime.evaluate", {
  expression,
  returnByValue: true,
  awaitPromise: true,
  userGesture: true,
});
console.log(JSON.stringify(result.result, null, 2));
client.ws.close();
