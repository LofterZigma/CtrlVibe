// 开发调试用：通过 WebView2 远程调试端口给应用页面截图。
// 用法：node scripts/shot.mjs <端口> <输出.png>
import fs from "node:fs";
const [port, out] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const send = (method, params) =>
  new Promise((resolve) => {
    const my = ++id;
    const on = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === my) {
        ws.removeEventListener("message", on);
        resolve(m.result);
      }
    };
    ws.addEventListener("message", on);
    ws.send(JSON.stringify({ id: my, method, params }));
  });
const r = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(out, Buffer.from(r.data, "base64"));
ws.close();
console.log("saved", out);
