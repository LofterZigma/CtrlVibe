// 1.14 英寸 240×135 LCD 的绘制（模拟器用）。版式参照产品渲染图：
// 顶部：USB/蓝牙图标 + 电量 + 时间；中间：工具图标 + 工具名、模型名 + 权限档位标签；底部：状态胶囊（录音中 00:12 等）。
// 内容全部来自电脑下发的 ScreenFrame；frame 为 null 表示链路断开，只画「未连接」。
// 画布按 devicePixelRatio 放大绘制，坐标仍按 240×135 的逻辑像素。

import { ICON_SIDE, type ScreenFrame } from "./protocol";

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

/** RGB565（小端）的 base64 → 画布。按内容缓存，每帧重画不重新解码 */
const iconCache = new Map<string, HTMLCanvasElement | null>();
export function iconCanvas(b64: string): HTMLCanvasElement | null {
  if (iconCache.has(b64)) return iconCache.get(b64)!;
  let out: HTMLCanvasElement | null = null;
  try {
    const bin = atob(b64);
    if (bin.length === ICON_SIDE * ICON_SIDE * 2) {
      const c = document.createElement("canvas");
      c.width = c.height = ICON_SIDE;
      const g = c.getContext("2d")!;
      const img = g.createImageData(ICON_SIDE, ICON_SIDE);
      for (let i = 0; i < ICON_SIDE * ICON_SIDE; i++) {
        const v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
        const r = (v >> 11) & 31, gg = (v >> 5) & 63, b = v & 31;
        img.data[i * 4] = (r << 3) | (r >> 2);
        img.data[i * 4 + 1] = (gg << 2) | (gg >> 4);
        img.data[i * 4 + 2] = (b << 3) | (b >> 2);
        img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      out = c;
    }
  } catch {
    out = null;
  }
  if (iconCache.size > 16) iconCache.clear();
  iconCache.set(b64, out);
  return out;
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

function disconnected(ctx: CanvasRenderingContext2D, tick: number, en: boolean) {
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
  ctx.fillText(en ? "Not connected" : "未连接", cx, 84);
  ctx.fillStyle = "#6b7487";
  ctx.font = `10.5px ${FONT}`;
  ctx.fillText(en ? "Plug in USB or turn on Bluetooth" : "插入 USB 线或打开蓝牙", cx, 106);
  ctx.textAlign = "left";
}

/** 右下角宠物预览：正方形，4 帧循环（每帧 250ms） */
/** 宠物造型按 38×38 设计，绘制时整体放大到 PET_SIZE */
const PET_BASE = 38;
const PET_SIZE = 76;
const PET_X = LCD_W - 6 - PET_SIZE;
/** 宠物贴右上角；顶栏的电量和时间收到它左边，底部胶囊占满整行 */
const PET_Y = 4;
const PET_FRAMES = 4;
const PET_FRAME_MS = 250;

function drawPet(ctx: CanvasRenderingContext2D, tick: number) {
  const f = Math.floor(tick / PET_FRAME_MS) % PET_FRAMES;
  ctx.save();
  ctx.fillStyle = "#161a22";
  roundRect(ctx, PET_X, PET_Y, PET_SIZE, PET_SIZE, 10);
  ctx.fill();
  ctx.beginPath();
  roundRect(ctx, PET_X, PET_Y, PET_SIZE, PET_SIZE, 10);
  ctx.clip();
  ctx.translate(PET_X, PET_Y);
  ctx.scale(PET_SIZE / PET_BASE, PET_SIZE / PET_BASE);
  const cx = PET_BASE / 2;
  const bob = f === 1 || f === 3 ? -1.5 : 0;
  const by = 23 + bob;
  // 尾巴：左右摆动
  ctx.strokeStyle = "#f0b27a";
  ctx.lineWidth = 2.5;
  ctx.lineCap = "round";
  const tw = [-3, 0, 3, 0][f];
  ctx.beginPath();
  ctx.moveTo(cx + 9, by + 5);
  ctx.quadraticCurveTo(cx + 15 + tw, by + 1, cx + 13 + tw, by - 5);
  ctx.stroke();
  // 身体
  ctx.fillStyle = "#f5c28b";
  ctx.beginPath();
  ctx.ellipse(cx, by + 4, 10, 7, 0, 0, Math.PI * 2);
  ctx.fill();
  // 头
  ctx.beginPath();
  ctx.arc(cx, by - 4, 8, 0, Math.PI * 2);
  ctx.fill();
  // 耳朵
  ctx.beginPath();
  ctx.moveTo(cx - 8, by - 6);
  ctx.lineTo(cx - 6, by - 14);
  ctx.lineTo(cx - 2, by - 10);
  ctx.moveTo(cx + 8, by - 6);
  ctx.lineTo(cx + 6, by - 14);
  ctx.lineTo(cx + 2, by - 10);
  ctx.fill();
  // 眼睛：第 3 帧眨眼
  ctx.fillStyle = "#1a1d24";
  if (f === 2) {
    ctx.fillRect(cx - 5, by - 4, 3, 1);
    ctx.fillRect(cx + 2, by - 4, 3, 1);
  } else {
    ctx.fillRect(cx - 5, by - 5, 2, 3);
    ctx.fillRect(cx + 3, by - 5, 2, 3);
  }
  // 嘴
  ctx.fillStyle = "#e08a8a";
  ctx.fillRect(cx - 1, by - 1, 2, 1);
  ctx.restore();
}

/** lang：没有帧（未连接）时用的语言；有帧时以 frame.lang 为准 */
export function drawLcd(ctx: CanvasRenderingContext2D, frame: ScreenFrame | null, tick: number, lang: "zh" | "en" = "zh") {
  const en = (frame?.lang ?? lang) === "en";
  const scale = ctx.canvas.width / LCD_W;
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (!frame) {
    disconnected(ctx, tick, en);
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

  battery(ctx, 60, 6.5, frame.top.battery, frame.top.charging);
  ctx.fillStyle = FG;
  ctx.font = `600 12px ${FONT}`;
  ctx.fillText(`${frame.top.battery}%`, 85, 11.5);

  ctx.textAlign = "right";
  ctx.fillText(frame.top.time, PET_X - 6, 11.5);
  ctx.textAlign = "left";

  ctx.fillStyle = "#1c212b";
  ctx.fillRect(0, 23, LCD_W, 1);

  // —— 中间：工具名、模型名、权限档位 ——
  // 模式名左侧的标志：内置 / 不显示（名字靠左）/ 自定义 24×24 图片
  const logo = frame.mid.logo ?? "builtin";
  const custom = logo === "custom" && frame.mid.icon ? iconCanvas(frame.mid.icon) : null;
  let nameX = 8;
  if (custom) {
    ctx.drawImage(custom, 5, 44 - ICON_SIDE / 2, ICON_SIDE, ICON_SIDE);
    nameX = 5 + ICON_SIDE + 5;
  } else if (logo !== "none") {
    toolIcon(ctx, frame.mid.tool, 16, 44);
    nameX = 30;
  }
  ctx.fillStyle = FG;
  ctx.font = `600 18px ${FONT}`;
  ctx.fillText(fit(ctx, frame.mid.tool || "—", PET_X - nameX - 6), nameX, 44.5);

  const perm = frame.mid.perm || "—";
  ctx.font = `600 12px ${FONT}`;
  const pw = Math.max(30, ctx.measureText(perm).width + 16);
  const px = PET_X - pw - 6;  // 权限档位卡挤到宠物左侧，高度不变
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
  let label = en ? "Record Ready" : "Record 待命";
  let extra = "";
  let extraColor = "";
  let icon: "mic" | "spin" | "ok" | "err" | "dot" = "dot";
  if (b.rec === "recording") {
    bg = "#3a1418";
    fg = "#ff6b6b";
    label = en ? "Recording" : "录音中";
    extra = `${mm}:${ss}`;
    extraColor = "#ff8a8a";
    icon = "mic";
  } else if (b.status === "processing") {
    bg = "#352a10";
    fg = "#fbbf24";
    label = b.message || (en ? "Processing" : "处理中");
    icon = "spin";
  } else if (b.status === "done") {
    bg = "#11301d";
    fg = "#4ade80";
    label = b.message || (en ? "Done" : "完成");
    icon = "ok";
  } else if (b.status === "error") {
    bg = "#3a1418";
    fg = "#ff7b7b";
    label = b.message || (en ? "Error" : "出错");
    icon = "err";
  } else if (b.message) {
    label = b.message;
  }

  ctx.fillStyle = bg;
  const capW = LCD_W - 6 - 6;
  roundRect(ctx, 6, 95, capW, 30, 7);
  ctx.fill();
  const iy = 110;

  // 额度进度条：只在空闲时画，取代图标和文字。剩余 >50% 绿、20–50% 黄、<20% 红
  const bars: [string, number][] = [];
  if (b.rec !== "recording" && b.status === "idle") {
    if (b.barA) bars.push([b.barA, b.barAPct ?? 0]);
    if (b.barB) bars.push([b.barB, b.barBPct ?? 0]);
  }
  function quotaBars() {
    const rowH = bars.length === 1 ? 14 : 9;
    const ys = bars.length === 1 ? [110] : [102.5, 117.5];
    const labelW = 22;
    const pctW = 30;
    const x0 = 6 + 6 + labelW;
    const x1 = 6 + capW - 6 - pctW;
    bars.forEach(([name, pctRaw], i) => {
      const pct = Math.max(0, Math.min(100, pctRaw));
      const color = pct > 50 ? "#4ade80" : pct >= 20 ? "#fbbf24" : "#ff6b6b";
      const cy = ys[i];
      ctx.font = `700 12px ${FONT}`;
      ctx.fillStyle = "#d6dbe4";
      ctx.textAlign = "left";
      ctx.fillText(fit(ctx, name, labelW - 2), 12, cy + 0.5);
      ctx.fillStyle = "#2a303c";
      roundRect(ctx, x0, cy - rowH / 2, x1 - x0, rowH, rowH / 2);
      ctx.fill();
      const fw = Math.round(((x1 - x0) * pct) / 100);
      if (fw > 0) {
        ctx.fillStyle = color;
        roundRect(ctx, x0, cy - rowH / 2, Math.max(fw, rowH), rowH, rowH / 2);
        ctx.fill();
      }
      ctx.fillStyle = color;
      ctx.textAlign = "right";
      ctx.fillText(`${pct}%`, 6 + capW - 6, cy + 0.5);
      ctx.textAlign = "left";
    });
  }
  if (bars.length) {
    quotaBars();
  } else {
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
  const maxLabel = capW - 44 - (extra ? 50 : 0);
  const shown = fit(ctx, label, maxLabel);
  ctx.fillText(shown, 31, iy + 0.5);
  if (extra) {
    const lw = ctx.measureText(shown).width;
    ctx.fillStyle = extraColor;
    ctx.font = `600 13px ${FONT}`;
    ctx.fillText(extra, 31 + lw + 10, iy + 0.5);
  }
  }

  drawPet(ctx, tick);

  // 背光亮度
  const bright = Math.max(5, Math.min(100, frame.brightness || 100));
  if (bright < 100) {
    ctx.fillStyle = `rgba(0,0,0,${((100 - bright) / 100) * 0.8})`;
    ctx.fillRect(0, 0, LCD_W, LCD_H);
  }
  ctx.restore();
}
