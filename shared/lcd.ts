// 1.14 英寸 240×135 LCD 的绘制。键盘固件和驱动里的屏幕预览共用这一份，保证两边看到的一样。
// 屏幕内容全部来自电脑下发的 ScreenFrame；frame 为 null 表示链路断开，只画「未连接」。

import type { ScreenFrame } from "./protocol";

export const LCD_W = 240;
export const LCD_H = 135;

const FONT = `"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
const BG = "#05070b";
const FG = "#e8edf5";
const DIM = "#7d8796";

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** 超出宽度时截断并加省略号 */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 0 && ctx.measureText(s + "…").width > max) s = s.slice(0, -1);
  return s + "…";
}

function battery(ctx: CanvasRenderingContext2D, x: number, y: number, level: number, charging: boolean) {
  ctx.strokeStyle = DIM;
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, 20, 9);
  ctx.fillStyle = DIM;
  ctx.fillRect(x + 21, y + 3, 2, 4);
  const color = level <= 15 && !charging ? "#ff4d4f" : level <= 30 ? "#fbbf24" : "#4ade80";
  ctx.fillStyle = color;
  ctx.fillRect(x + 2, y + 2, Math.round((17 * Math.max(0, Math.min(100, level))) / 100), 6);
  if (charging) {
    ctx.fillStyle = "#fde047";
    ctx.beginPath();
    ctx.moveTo(x + 11, y + 1);
    ctx.lineTo(x + 7, y + 5.5);
    ctx.lineTo(x + 10, y + 5.5);
    ctx.lineTo(x + 9, y + 9);
    ctx.lineTo(x + 13, y + 4.5);
    ctx.lineTo(x + 10, y + 4.5);
    ctx.closePath();
    ctx.fill();
  }
}

function disconnected(ctx: CanvasRenderingContext2D, tick: number) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, LCD_W, LCD_H);
  ctx.strokeStyle = "#475569";
  ctx.lineWidth = 2;
  // 断开的插头图标
  const cx = LCD_W / 2;
  ctx.beginPath();
  ctx.moveTo(cx - 26, 52);
  ctx.lineTo(cx - 8, 52);
  ctx.moveTo(cx + 8, 52);
  ctx.lineTo(cx + 26, 52);
  ctx.stroke();
  ctx.strokeRect(cx - 12, 44, 6, 16);
  ctx.strokeRect(cx + 6, 44, 6, 16);
  const blink = Math.floor(tick / 600) % 2 === 0;
  ctx.fillStyle = blink ? "#cbd5e1" : "#94a3b8";
  ctx.font = `bold 18px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("未连接", cx, 86);
  ctx.fillStyle = "#64748b";
  ctx.font = `10px ${FONT}`;
  ctx.fillText("插入 USB 线或打开蓝牙", cx, 108);
  ctx.textAlign = "left";
}

/**
 * @param tick 毫秒时间戳，只用来画动画（处理中转圈、录音红点闪烁）
 */
export function drawLcd(ctx: CanvasRenderingContext2D, frame: ScreenFrame | null, tick: number) {
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  if (!frame) {
    disconnected(ctx, tick);
    ctx.restore();
    return;
  }
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, LCD_W, LCD_H);
  ctx.textBaseline = "middle";

  // —— 顶部：连接方式、电量、时间 ——
  ctx.fillStyle = "#0d1320";
  ctx.fillRect(0, 0, LCD_W, 18);
  ctx.font = `bold 10px ${FONT}`;
  const link = frame.top.link;
  ctx.fillStyle = link === "usb" ? "#38bdf8" : link === "ble" ? "#818cf8" : DIM;
  ctx.textAlign = "left";
  ctx.fillText(link === "usb" ? "USB" : link === "ble" ? "ᛒ 蓝牙" : "--", 6, 9.5);
  ctx.fillStyle = FG;
  ctx.textAlign = "center";
  ctx.fillText(frame.top.time, LCD_W / 2, 9.5);
  ctx.textAlign = "right";
  ctx.fillStyle = DIM;
  ctx.font = `10px ${FONT}`;
  ctx.fillText(`${frame.top.battery}%`, LCD_W - 32, 9.5);
  battery(ctx, LCD_W - 29, 4, frame.top.battery, frame.top.charging);

  // —— 中间：工具名、模型名、权限档位 ——
  ctx.textAlign = "left";
  ctx.fillStyle = FG;
  ctx.font = `bold 20px ${FONT}`;
  ctx.fillText(fit(ctx, frame.mid.tool || "—", 228), 6, 36);

  ctx.font = `13px ${FONT}`;
  const model = fit(ctx, frame.mid.model || "—", 140);
  const mw = ctx.measureText(model).width;
  if (frame.mid.modelSelect) {
    ctx.fillStyle = "#e8edf5";
    roundRect(ctx, 4, 52, mw + 26, 18, 4);
    ctx.fill();
    ctx.fillStyle = BG;
    ctx.fillText("‹", 8, 61.5);
    ctx.fillText(model, 16, 61.5);
    ctx.fillText("›", 18 + mw, 61.5);
  } else {
    ctx.fillStyle = "#a5b4fc";
    ctx.fillText(model, 6, 61.5);
  }

  const perm = frame.mid.perm || "—";
  ctx.font = `bold 11px ${FONT}`;
  const pw = ctx.measureText(perm).width + 16;
  const px = LCD_W - pw - 6;
  ctx.fillStyle = frame.mid.permColor || "#64748b";
  roundRect(ctx, px, 52, pw, 18, 9);
  ctx.fill();
  ctx.fillStyle = "#0b0f17";
  ctx.textAlign = "center";
  ctx.fillText(perm, px + pw / 2, 61.5);
  ctx.textAlign = "left";

  // 分隔线
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(6, 80, LCD_W - 12, 1);

  // —— 底部：录音状态与计时、处理状态、错误提示 ——
  const b = frame.bottom;
  let x = 6;
  if (b.rec === "recording") {
    const on = Math.floor(tick / 500) % 2 === 0;
    ctx.fillStyle = on ? "#ef4444" : "#7f1d1d";
    ctx.beginPath();
    ctx.arc(x + 5, 95, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fca5a5";
    ctx.font = `bold 13px ${FONT}`;
    const mm = String(Math.floor(b.recSecs / 60)).padStart(2, "0");
    const ss = String(b.recSecs % 60).padStart(2, "0");
    ctx.fillText(`录音中 ${mm}:${ss}`, x + 15, 95.5);
  } else {
    ctx.fillStyle = DIM;
    ctx.font = `11px ${FONT}`;
    ctx.fillText("● Record 待命", x, 95.5);
  }

  let statusText = "";
  let statusColor = DIM;
  if (b.status === "processing") {
    statusColor = "#fbbf24";
    const r = 5;
    const cx = LCD_W - 14;
    ctx.strokeStyle = statusColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const a = (tick / 160) % (Math.PI * 2);
    ctx.arc(cx, 95, r, a, a + Math.PI * 1.4);
    ctx.stroke();
    statusText = "处理中";
  } else if (b.status === "done") {
    statusColor = "#4ade80";
    statusText = "✓ 完成";
  } else if (b.status === "error") {
    statusColor = "#f87171";
    statusText = "✕ 出错";
  }
  if (statusText) {
    ctx.font = `bold 11px ${FONT}`;
    ctx.fillStyle = statusColor;
    ctx.textAlign = "right";
    ctx.fillText(statusText, b.status === "processing" ? LCD_W - 24 : LCD_W - 6, 95.5);
    ctx.textAlign = "left";
  }

  if (b.message) {
    ctx.font = `11px ${FONT}`;
    ctx.fillStyle = b.status === "error" ? "#fca5a5" : "#cbd5e1";
    ctx.fillText(fit(ctx, b.message, LCD_W - 12), 6, 118);
  }

  // 背光：亮度越低越暗
  const bright = Math.max(5, Math.min(100, frame.brightness || 100));
  if (bright < 100) {
    ctx.fillStyle = `rgba(0,0,0,${((100 - bright) / 100) * 0.85})`;
    ctx.fillRect(0, 0, LCD_W, LCD_H);
  }
  ctx.restore();
}
