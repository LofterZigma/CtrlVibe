// 灯条每颗灯珠在某一时刻的颜色。模拟器的灯条和驱动里的灯效预览共用。

import type { LightCmd } from "./protocol";

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [255, 255, 255];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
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
