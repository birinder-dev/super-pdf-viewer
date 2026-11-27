const BASE = "http://127.0.0.1:9333";
const list = async () => (await (await fetch(BASE + "/json/list")).json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function connect(u) {
  const ws = new WebSocket(u);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const p = new Map();
  const events = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && p.has(m.id)) {
      const { res, rej } = p.get(m.id);
      p.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    } else if (m.method) events.push(m);
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      p.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { ws, send, events };
}

// Close existing viewers.
for (const t of (await list()).filter((t) => t.url.includes("/viewer/viewer.html"))) {
  await fetch(`${BASE}/json/close/${t.id}`);
}
await sleep(400);

let ts = await list();
const pg = ts.find((t) => t.type === "page");
const c = await connect(pg.webSocketDebuggerUrl);
await c.send("Page.enable");
await c.send("Runtime.enable");
await c.send("Log.enable");

const t0 = Date.now();
await c.send("Page.navigate", { url: "http://127.0.0.1:8124/sample.pdf" });

let viewer = null;
for (let i = 0; i < 60; i++) {
  await sleep(250);
  viewer = (await list()).find((t) => t.url.includes("/viewer/viewer.html"));
  if (viewer) break;
}
console.log("viewer target after", Date.now() - t0, "ms", viewer?.url);

const v = await connect(viewer.webSocketDebuggerUrl);
await v.send("Runtime.enable");
await v.send("Log.enable");

const state = async () =>
  (
    await v.send("Runtime.evaluate", {
      expression: `JSON.stringify({
        loading: !document.getElementById('loading').hidden,
        body: document.body.className,
        pages: document.querySelectorAll('.page').length,
        rendered: document.querySelectorAll('.page canvas').length,
        zoom: document.getElementById('zoomLabel').textContent,
        pos: localStorage.getItem('spv:pos:url:http://127.0.0.1:8124/sample.pdf'),
        err: document.getElementById('error').hidden ? null : document.getElementById('errorMsg').textContent
      })`,
      returnByValue: true,
    })
  ).result.value;

for (let i = 0; i < 16; i++) {
  await sleep(500);
  console.log(((Date.now() - t0) / 1000).toFixed(1) + "s", await state());
}

for (const e of v.events.slice(-25)) {
  if (e.method === "Log.entryAdded") console.log("LOG", e.params.entry.level, e.params.entry.text.slice(0, 200));
  if (e.method === "Runtime.exceptionThrown") console.log("EXC", JSON.stringify(e.params.exceptionDetails).slice(0, 300));
  if (e.method === "Runtime.consoleAPICalled")
    console.log("CONSOLE", e.params.type, (e.params.args || []).map((a) => a.value ?? a.description).join(" ").slice(0, 250));
}

v.ws.close();
c.ws.close();
process.exit(0);
