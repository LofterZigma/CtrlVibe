// 1.14 英寸 240×135 LCD 的绘制（模拟器用）。版式参照产品渲染图：
// 顶部：USB/蓝牙图标 + 电量 + 时间；中间：工具图标 + 工具名、模型名 + 权限档位标签；底部：状态胶囊（录音中 00:12 等）。
// 内容全部来自电脑下发的 ScreenFrame；frame 为 null 表示链路断开，只画「未连接」。
// 画布按 devicePixelRatio 放大绘制，坐标仍按 240×135 的逻辑像素。

import type { ScreenFrame } from "./protocol";

export const LCD_W = 240;
export const LCD_H = 135;

const FONT = `"Segoe UI","PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
const BG = "#0a0c10";
const FG = "#f1f4f8";
const DIM = "#8a93a3";

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 0 && ctx.measureText(s + "…").width > max) s = s.slice(0, -1);
  return s + "…";
}

/** USB 三叉图标 */
function usbIcon(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + 5);
  ctx.lineTo(x + 12, y + 5);
  ctx.moveTo(x + 4, y + 5);
  ctx.lineTo(x + 7, y + 1.5);
  ctx.lineTo(x + 9, y + 1.5);
  ctx.moveTo(x + 6, y + 5);
  ctx.lineTo(x + 8, y + 8.5);
  ctx.lineTo(x + 10, y + 8.5);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x + 1, y + 5, 1.6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x + 9, y + 0.3, 2.4, 2.4);
  ctx.beginPath();
  ctx.arc(x + 11, y + 8.5, 1.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + 12, y + 3.2);
  ctx.lineTo(x + 14.5, y + 5);
  ctx.lineTo(x + 12, y + 6.8);
  ctx.fill();
  ctx.restore();
}

/** 蓝牙符号 */
function bleIcon(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x, y + 2.5);
  ctx.lineTo(x + 6, y + 7.5);
  ctx.lineTo(x + 3, y + 10);
  ctx.lineTo(x + 3, y);
  ctx.lineTo(x + 6, y + 2.5);
  ctx.lineTo(x, y + 7.5);
  ctx.stroke();
  ctx.restore();
}

function battery(ctx: CanvasRenderingContext2D, x: number, y: number, level: number, charging: boolean) {
  const color = level <= 15 && !charging ? "#ff4d4f" : level <= 30 ? "#fbbf24" : "#34d058";
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.2;
  roundRect(ctx, x + 0.5, y + 0.5, 18, 9, 2);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillRect(x + 19.5, y + 3, 1.6, 4);
  ctx.fillRect(x + 2.5, y + 2.5, Math.max(1, Math.round((14 * Math.max(0, Math.min(100, level))) / 100)), 5);
  if (charging) {
    ctx.fillStyle = "#0a0c10";
    ctx.beginPath();
    ctx.moveTo(x + 10.5, y + 1.5);
    ctx.lineTo(x + 7, y + 5.5);
    ctx.lineTo(x + 9.5, y + 5.5);
    ctx.lineTo(x + 8.5, y + 8.5);
    ctx.lineTo(x + 12, y + 4.5);
    ctx.lineTo(x + 9.5, y + 4.5);
    ctx.closePath();
    ctx.fill();
  }
}

/** 工具名旁边的小图标：Claude Code 用橙色星芒，Cursor 用方块，Codex 用花括号，其它用圆点 */
function toolIcon(ctx: CanvasRenderingContext2D, tool: string, cx: number, cy: number) {
  const t = tool.toLowerCase();
  ctx.save();
  if (t.includes("claude")) {
    ctx.strokeStyle = "#e8835a";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const r = i % 2 === 0 ? 7 : 5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 1.5, cy + Math.sin(a) * 1.5);
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }
  } else if (t.includes("cursor")) {
    ctx.fillStyle = "#d9dde5";
    ctx.beginPath();
    ctx.moveTo(cx, cy - 7);
    ctx.lineTo(cx + 6, cy - 3.5);
    ctx.lineTo(cx + 6, cy + 3.5);
    ctx.lineTo(cx, cy + 7);
    ctx.lineTo(cx - 6, cy + 3.5);
    ctx.lineTo(cx - 6, cy - 3.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#0a0c10";
    ctx.beginPath();
    ctx.moveTo(cx - 2, cy - 2);
    ctx.lineTo(cx + 4, cy);
    ctx.lineTo(cx - 2, cy + 3);
    ctx.closePath();
    ctx.fill();
  } else if (t.includes("codex")) {
    ctx.strokeStyle = "#8ab4ff";
    ctx.lineWidth = 1.8;
    ctx.font = `bold 15px ${FONT}`;
    ctx.fillStyle = "#8ab4ff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("{ }", cx, cy + 0.5);
  } else {
    ctx.fillStyle = "#a78bfa";
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function micIcon(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.3;
  roundRect(ctx, x + 2.5, y, 5, 8, 2.5);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 5, y + 5, 4.5, 0.15 * Math.PI, 0.85 * Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 5, y + 9.5);
  ctx.lineTo(x + 5, y + 11.5);
  ctx.stroke();
  ctx.restore();
}

function disconnected(ctx: CanvasRenderingContext2D, tick: number) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, LCD_W, LCD_H);
  const cx = LCD_W / 2;
  ctx.strokeStyle = "#5b6576";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(cx - 30, 50);
  ctx.lineTo(cx - 10, 50);
  ctx.moveTo(cx + 10, 50);
  ctx.lineTo(cx + 30, 50);
  ctx.stroke();
  roundRect(ctx, cx - 14, 42, 7, 16, 2);
  ctx.stroke();
  roundRect(ctx, cx + 7, 42, 7, 16, 2);
  ctx.stroke();
  const on = Math.floor(tick / 700) % 2 === 0;
  ctx.fillStyle = on ? "#e2e8f0" : "#9aa4b5";
  ctx.font = `600 19px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("未连接", cx, 84);
  ctx.fillStyle = "#6b7487";
  ctx.font = `10.5px ${FONT}`;
  ctx.fillText("插入 USB 线或打开蓝牙", cx, 106);
  ctx.textAlign = "left";
}

export function drawLcd(ctx: CanvasRenderingContext2D, frame: ScreenFrame | null, tick: number) {
  const scale = ctx.canvas.width / LCD_W;
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (!frame) {
    disconnected(ctx, tick);
    ctx.restore();
    return;
  }
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, LCD_W, LCD_H);
  ctx.textBaseline = "middle";

  // —— 顶部：连接方式、电量、时间 ——
  const link = frame.top.link;
  const linkColor = link === "usb" ? "#4cc2ff" : link === "ble" ? "#7f9cff" : DIM;
  if (link === "ble") bleIcon(ctx, 10, 6, linkColor);
  else usbIcon(ctx, 8, 6, linkColor);
  ctx.font = `600 12px ${FONT}`;
  ctx.fillStyle = linkColor;
  ctx.textAlign = "left";
  ctx.fillText(link === "usb" ? "USB" : link === "ble" ? "BLE" : "--", 26, 11.5);

  battery(ctx, 86, 6.5, frame.top.battery, frame.top.charging);
  ctx.fillStyle = FG;
  ctx.font = `600 12px ${FONT}`;
  ctx.fillText(`${frame.top.battery}%`, 111, 11.5);

  ctx.textAlign = "right";
  ctx.fillText(frame.top.time, LCD_W - 8, 11.5);
  ctx.textAlign = "left";

  ctx.fillStyle = "#1c212b";
  ctx.fillRect(0, 23, LCD_W, 1);

  // —— 中间：工具名、模型名、权限档位 ——
  toolIcon(ctx, frame.mid.tool, 16, 44);
  ctx.fillStyle = FG;
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText(fit(ctx, frame.mid.tool || "—", LCD_W - 40), 30, 44.5);

  const perm = frame.mid.perm || "—";
  ctx.font = `600 12px ${FONT}`;
  const pw = Math.max(30, ctx.measureText(perm).width + 16);
  const px = LCD_W - pw - 8;
  const pc = frame.mid.permColor || "#64748b";
  ctx.fillStyle = pc + "33";
  roundRect(ctx, px, 61, pw, 19, 5);
  ctx.fill();
  ctx.strokeStyle = pc;
  ctx.lineWidth = 1;
  roundRect(ctx, px + 0.5, 61.5, pw - 1, 18, 5);
  ctx.stroke();
  ctx.fillStyle = pc;
  ctx.textAlign = "center";
  ctx.fillText(perm, px + pw / 2, 71);
  ctx.textAlign = "left";

  ctx.font = `500 16px ${FONT}`;
  const model = fit(ctx, frame.mid.model || "—", px - 22);
  if (frame.mid.modelSelect) {
    const mw = ctx.measureText(model).width;
    ctx.fillStyle = "#2b3550";
    roundRect(ctx, 6, 61, mw + 24, 20, 5);
    ctx.fill();
    ctx.fillStyle = "#a9c1ff";
    ctx.fillText("‹", 9, 71);
    ctx.fillStyle = FG;
    ctx.fillText(model, 18, 71);
    ctx.fillStyle = "#a9c1ff";
    ctx.fillText("›", 20 + mw, 71);
  } else {
    ctx.fillStyle = "#d6dbe4";
    ctx.fillText(model, 9, 71);
  }

  // —— 底部：状态胶囊 ——
  const b = frame.bottom;
  const mm = String(Math.floor(b.recSecs / 60)).padStart(2, "0");
  const ss = String(b.recSecs % 60).padStart(2, "0");
  let bg = "#161a22";
  let fg = DIM;
  let label = "Record 待命";
  let extra = "";
  let extraColor = "";
  let icon: "mic" | "spin" | "ok" | "err" | "dot" = "dot";
  if (b.rec === "recording") {
    bg = "#3a1418";
    fg = "#ff6b6b";
    label = "录音中";
    extra = `${mm}:${ss}`;
    extraColor = "#ff8a8a";
    icon = "mic";
  } else if (b.status === "processing") {
    bg = "#352a10";
    fg = "#fbbf24";
    label = b.message || "处理中";
    icon = "spin";
  } else if (b.status === "done") {
    bg = "#11301d";
    fg = "#4ade80";
    label = b.message || "完成";
    icon = "ok";
  } else if (b.status === "error") {
    bg = "#3a1418";
    fg = "#ff7b7b";
    label = b.message || "出错";
    icon = "err";
  } else if (b.message) {
    label = b.message;
  }

  ctx.fillStyle = bg;
  roundRect(ctx, 6, 95, LCD_W - 12, 30, 7);
  ctx.fill();
  const iy = 110;
  if (icon === "mic") {
    const on = Math.floor(tick / 500) % 2 === 0;
    micIcon(ctx, 13, iy - 6, on ? fg : "#9a3b3b");
  } else if (icon === "spin") {
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2;
    const a = (tick / 150) % (Math.PI * 2);
    ctx.beginPath();
    ctx.arc(19, iy, 5, a, a + Math.PI * 1.4);
    ctx.stroke();
  } else if (icon === "ok") {
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, iy);
    ctx.lineTo(18, iy + 4);
    ctx.lineTo(24, iy - 4);
    ctx.stroke();
  } else if (icon === "err") {
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(15, iy - 4);
    ctx.lineTo(23, iy + 4);
    ctx.moveTo(23, iy - 4);
    ctx.lineTo(15, iy + 4);
    ctx.stroke();
  } else {
    ctx.fillStyle = "#e5484d";
    ctx.beginPath();
    ctx.arc(19, iy, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.font = `600 13px ${FONT}`;
  ctx.fillStyle = fg;
  const maxLabel = LCD_W - 50 - (extra ? 50 : 0);
  const shown = fit(ctx, label, maxLabel);
  ctx.fillText(shown, 31, iy + 0.5);
  if (extra) {
    const lw = ctx.measureText(shown).width;
    ctx.fillStyle = extraColor;
    ctx.font = `600 13px ${FONT}`;
    ctx.fillText(extra, 31 + lw + 10, iy + 0.5);
  }

  // 背光亮度
  const bright = Math.max(5, Math.min(100, frame.brightness || 100));
  if (bright < 100) {
    ctx.fillStyle = `rgba(0,0,0,${((100 - bright) / 100) * 0.8})`;
    ctx.fillRect(0, 0, LCD_W, LCD_H);
  }
  ctx.restore();
}
