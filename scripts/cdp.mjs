// 开发调试用：通过 WebView2 的远程调试端口在应用页面里执行一段 JS，打印结果。
// 用法：node scripts/cdp.mjs <端口> "<表达式>"
// 应用需以环境变量 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<端口> 启动。
const [port, expr] = process.argv.slice(2);
const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const page = targets.find((t) => t.type === "page");
if (!page) throw new Error("没有找到页面");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
const send = (method, params) =>
  new Promise((resolve) => {
    const id = Math.floor(Math.random() * 1e9);
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === id) {
        ws.removeEventListener("message", onMsg);
        resolve(m);
      }
    };
    ws.addEventListener("message", onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
const r = await send("Runtime.evaluate", {
  expression: `(async () => { ${expr} })()`,
  awaitPromise: true,
  returnByValue: true,
});
if (r.result?.exceptionDetails) {
  console.error("异常：", JSON.stringify(r.result.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(typeof r.result?.result?.value === "string" ? r.result.result.value : JSON.stringify(r.result?.result?.value, null, 2));
ws.close();
