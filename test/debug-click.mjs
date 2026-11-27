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
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && p.has(m.id)) {
      const { res, rej } = p.get(m.id);
      p.delete(m.id);
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      p.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  return { ws, send };
}

const ts = await list();
const pg = ts.find((t) => t.type === "page");
const c = await connect(pg.webSocketDebuggerUrl);
await c.send("Runtime.enable");

const ev = async (expression) => {
  const r = await c.send("Runtime.evaluate", { expression, returnByValue: true, userGesture: true });
  console.log(JSON.stringify(r).slice(0, 800));
};

await ev("location.href + ' | ' + document.title + ' | ' + [...document.querySelectorAll('a')].map(a => a.id + '=' + a.href).join(',')");
await ev("document.getElementById('pdf-link')?.click()");
await sleep(3000);
await ev("location.href");
c.ws.close();
process.exit(0);
