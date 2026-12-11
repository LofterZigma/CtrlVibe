import { useEffect, useState } from "react";
import { ICON_SIDE } from "@shared/protocol";
import { tr } from "../i18n";

/** 键盘屏幕底色，与 IconCropper 的一致 */
const BG = "#0a0c10";
/** 深色屏幕上给 currentColor 的默认色 */
const FG = "#e6e8ee";
/** 外圈宽度占画布的比例 */
const RING = 0.25;
/** 外圈里允许的墨迹上限：10% 墨迹 = 90% 透明，留 0.5% 抗锯齿余量 */
const RING_INK_LIMIT = 0.095;

import claudeSvg from "../assets/logos/claude.svg?raw";
import openaiSvg from "../assets/logos/openai.svg?raw";
import geminiSvg from "../assets/logos/gemini.svg?raw";
import deepseekSvg from "../assets/logos/deepseek.svg?raw";
import qwenSvg from "../assets/logos/qwen.svg?raw";
import kimiSvg from "../assets/logos/kimi.svg?raw";
import grokSvg from "../assets/logos/grok.svg?raw";
import mistralSvg from "../assets/logos/mistral.svg?raw";
import metaSvg from "../assets/logos/meta.svg?raw";
import perplexitySvg from "../assets/logos/perplexity.svg?raw";
import huggingfaceSvg from "../assets/logos/huggingface.svg?raw";
import ollamaSvg from "../assets/logos/ollama.svg?raw";
import copilotSvg from "../assets/logos/copilot.svg?raw";
import cursorSvg from "../assets/logos/cursor.svg?raw";
import vscodeSvg from "../assets/logos/vscode.svg?raw";
import codexSvg from "../assets/logos/codex.svg?raw";
import windsurfSvg from "../assets/logos/windsurf.svg?raw";
import zedSvg from "../assets/logos/zed.svg?raw";
import jetbrainsSvg from "../assets/logos/jetbrains.svg?raw";
import vscodiumSvg from "../assets/logos/vscodium.svg?raw";

type Preset = { id: string; label: string; svg: string };

const PRESETS: Preset[] = [
  { id: "claude", label: "Claude", svg: claudeSvg },
  { id: "openai", label: "ChatGPT", svg: openaiSvg },
  { id: "gemini", label: "Gemini", svg: geminiSvg },
  { id: "deepseek", label: "DeepSeek", svg: deepseekSvg },
  { id: "qwen", label: "Qwen", svg: qwenSvg },
  { id: "kimi", label: "Kimi", svg: kimiSvg },
  { id: "grok", label: "Grok", svg: grokSvg },
  { id: "mistral", label: "Mistral", svg: mistralSvg },
  { id: "meta", label: "Meta", svg: metaSvg },
  { id: "perplexity", label: "Perplexity", svg: perplexitySvg },
  { id: "huggingface", label: "HF", svg: huggingfaceSvg },
  { id: "ollama", label: "Ollama", svg: ollamaSvg },
  { id: "copilot", label: "Copilot", svg: copilotSvg },
  { id: "cursor", label: "Cursor", svg: cursorSvg },
  { id: "vscode", label: "VS Code", svg: vscodeSvg },
  { id: "codex", label: "Codex", svg: codexSvg },
  { id: "windsurf", label: "Windsurf", svg: windsurfSvg },
  { id: "zed", label: "Zed", svg: zedSvg },
  { id: "jetbrains", label: "JetBrains", svg: jetbrainsSvg },
  { id: "vscodium", label: "VSCodium", svg: vscodiumSvg },
];

/** 读 viewBox 并给根节点补上宽高，保证浏览器按真实比例栅格化 */
function normalize(raw: string): { svg: string; w: number; h: number } {
  const s = raw.replace(/\s+/g, " ").replaceAll("currentColor", FG).replaceAll("#ffff\"", "#ffffff\"");
  const vb = s.match(/viewBox="([\d.\-\s]+)"/)?.[1].trim().split(/[\s,]+/).map(Number);
  const w = vb && vb.length === 4 && vb[2] > 0 ? vb[2] : 24;
  const h = vb && vb.length === 4 && vb[3] > 0 ? vb[3] : 24;
  const viewBox = vb && vb.length === 4 ? vb.join(" ") : `0 0 ${w} ${h}`;
  // 重建根节点：保留原有属性但去掉 width/height/style/viewBox，再补上确定的 viewBox 与像素尺寸
  const k = 96 / Math.max(w, h);
  const root = s.match(/<svg\b[^>]*>/)?.[0];
  if (!root) return { svg: s, w, h };
  const attrs = root
    .replace(/^<svg\b/, "")
    .replace(/>$/, "")
    .replace(/\s(width|height|style|viewBox)="[^"]*"/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const rebuilt = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${Math.round(w * k)}" height="${Math.round(h * k)}"${attrs ? " " + attrs : ""}>`;
  return { svg: s.replace(root, rebuilt), w, h };
}

const uriOf = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** 规范化结果按 id 缓存，避免每次渲染重复做字符串替换 */
const normCache = new Map<string, { svg: string; w: number; h: number; uri: string }>();
function prepared(p: Preset) {
  let v = normCache.get(p.id);
  if (!v) {
    const n = normalize(p.svg);
    v = { ...n, uri: uriOf(n.svg) };
    normCache.set(p.id, v);
  }
  return v;
}

/** 把品牌 SVG 等比缩放进 24×24 画布，再转成 RGB565 小端 base64（与 mode.icon 一致） */

/** 按 fit 比例居中画到 24×24 上（先铺屏幕底色），返回画布 */
function drawAt(img: HTMLImageElement, w: number, h: number, fit: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = ICON_SIDE;
  const g = c.getContext("2d")!;
  g.fillStyle = BG;
  g.fillRect(0, 0, ICON_SIDE, ICON_SIDE);
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  const box = ICON_SIDE * fit;
  const k = Math.min(box / w, box / h);
  const dw = w * k;
  const dh = h * k;
  g.drawImage(img, (ICON_SIDE - dw) / 2, (ICON_SIDE - dh) / 2, dw, dh);
  return c;
}

/** 外圈 15% 里「与屏幕底色明显不同」的像素占比 */
function ringInk(c: HTMLCanvasElement): number {
  const { data } = c.getContext("2d")!.getImageData(0, 0, ICON_SIDE, ICON_SIDE);
  const bg = [0x0a, 0x0c, 0x10];
  const lo = ICON_SIDE * RING;
  const hi = ICON_SIDE * (1 - RING);
  let ring = 0;
  let ink = 0;
  for (let y = 0; y < ICON_SIDE; y++) {
    for (let x = 0; x < ICON_SIDE; x++) {
      if (!(x < lo || x >= hi || y < lo || y >= hi)) continue;
      ring++;
      const i = (y * ICON_SIDE + x) * 4;
      const diff = Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
      if (diff > 24) ink++;
    }
  }
  return ink / ring;
}

/**
 * 求满足「外圈 15% 中 ≥90% 透明」的最大缩放比。
 * 按最终 24×24 像素判定（而不是高分辨率），因为键盘上看到的就是这 24 个像素。
 */
function fitScale(img: HTMLImageElement, w: number, h: number): number {
  if (ringInk(drawAt(img, w, h, 1)) <= RING_INK_LIMIT) return 1;
  let lo = 0.4;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    if (ringInk(drawAt(img, w, h, mid)) <= RING_INK_LIMIT) lo = mid;
    else hi = mid;
  }
  return lo;
}

async function renderPreset(p: Preset): Promise<string> {
  const { uri, w, h } = prepared(p);
  const img = new Image();
  await new Promise<void>((res, rej) => {
    img.onload = () => res();
    img.onerror = () => rej(new Error(p.id));
    img.src = uri;
  });
  const c = drawAt(img, w, h, fitScale(img, w, h));
  const { data } = c.getContext("2d")!.getImageData(0, 0, ICON_SIDE, ICON_SIDE);
  const out = new Uint8Array(ICON_SIDE * ICON_SIDE * 2);
  for (let i = 0; i < ICON_SIDE * ICON_SIDE; i++) {
    const v = ((data[i * 4] >> 3) << 11) | ((data[i * 4 + 1] >> 2) << 5) | (data[i * 4 + 2] >> 3);
    out[i * 2] = v & 0xff;
    out[i * 2 + 1] = v >> 8;
  }
  let s = "";
  out.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}

/** 预选图标网格：AI 模型 + 开发工具，点一下直接设为自定义屏幕标志 */
export function PresetIcons({ current, onPick }: { current: string; onPick: (b64: string) => void }) {
  const [b64s, setB64s] = useState<Record<string, string>>({});
  useEffect(() => {
    let dead = false;
    (async () => {
      const out: Record<string, string> = {};
      for (const p of PRESETS) {
        try {
          out[p.id] = await renderPreset(p);
        } catch {
          /* 单个失败就跳过 */
        }
      }
      if (!dead) setB64s(out);
    })();
    return () => {
      dead = true;
    };
  }, []);
  return (
    <div className="preset-block">
      <span className="preset-label">{tr("预选图标", "Preset icons")}</span>
      <div className="icon-presets">
        {PRESETS.map((p) => {
          const active = !!current && b64s[p.id] === current;
          return (
            <button
              key={p.id}
              title={p.label}
              className={`icon-preset${active ? " on" : ""}`}
              disabled={!b64s[p.id]}
              onClick={() => b64s[p.id] && onPick(b64s[p.id])}
            >
              <img src={prepared(p).uri} alt={p.label} draggable={false} />
              <span>{p.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
