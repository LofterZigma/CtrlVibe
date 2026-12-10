// 灯条每颗灯珠在某一时刻的颜色。模拟器的灯条和驱动里的灯效预览共用。

import type { LightCmd } from "./protocol";

/** 键盘灯珠是 WS2812：红绿蓝各 8 位（24 位色），没有白光灯芯。 */
export const LED_CHANNEL_MAX = 255;

/**
 * 解析 `#rrggbb`（也接受 `#rgb`）。解析失败返回黑色，和固件一致：
 * 固件收到无法解析的颜色会把灯全部熄灭，预览不应显示成别的颜色。
 */
export function hexToRgb(hex: string): [number, number, number] {
  let h = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return [0, 0, 0];
  const n = parseInt(h, 16);
  return [(n >> 16) & LED_CHANNEL_MAX, (n >> 8) & LED_CHANNEL_MAX, n & LED_CHANNEL_MAX];
}

/** 返回 0–1 的亮度系数 */
export function ledLevel(cmd: LightCmd, t: number, index: number, count: number): number {
  const base = Math.max(0, Math.min(100, cmd.brightness)) / 100;
  switch (cmd.effect) {
    case "off":
      return 0;
    case "solid":
      return base;
    case "breath":
      return base * (0.15 + 0.85 * (0.5 - 0.5 * Math.cos((t / 2200) * Math.PI * 2)));
    case "blink":
      return Math.floor(t / 350) % 2 === 0 ? base : 0.04;
    case "flow": {
      const head = ((t / 90) % (count + 4)) - 2;
      const d = Math.abs(index - head);
      return base * Math.max(0.12, 1 - d / 3);
    }
  }
}

export function ledCss(cmd: LightCmd, t: number, index: number, count: number): { color: string; glow: string } {
  const [r, g, b] = hexToRgb(cmd.color);
  const k = ledLevel(cmd, t, index, count);
  return {
    color: `rgba(${r},${g},${b},${0.12 + 0.88 * k})`,
    glow: k > 0.05 ? `0 0 ${4 + 14 * k}px rgba(${r},${g},${b},${0.85 * k})` : "none",
  };
}
