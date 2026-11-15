// 配置区里的键盘示意图：九个按键、旋钮、拨杆、灯条、屏幕，点哪个配哪个
import { useEffect, useRef, useState } from "react";
import { drawLcd, LCD_H, LCD_W } from "@shared/lcd";
import { ledCss } from "@shared/lights";
import type { LightCmd, ScreenFrame } from "@shared/protocol";
import { describeAction } from "../api";
import { useApp, type Selection } from "../state";

function useTick(active = true) {
  const [t, setT] = useState(0);
  useEffect(() => {
    if (!active) return;
    let id = 0;
    const loop = (now: number) => {
      setT(now);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [active]);
  return t;
}

export function LedStrip({ cmd, count = 16 }: { cmd: LightCmd | null; count?: number }) {
  const t = useTick(true);
  const c: LightCmd = cmd ?? { state: "idle", color: "#334155", effect: "off", brightness: 0 };
  return (
    <div className="ledstrip">
      {Array.from({ length: count }, (_, i) => {
        const { color, glow } = ledCss(c, t, i, count);
        return <i key={i} style={{ background: color, boxShadow: glow }} />;
      })}
    </div>
  );
}

export function LcdPreview({ frame, scale = 1.5 }: { frame: ScreenFrame | null; scale?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const t = useTick(true);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) drawLcd(ctx, frame, t);
  }, [frame, t]);
  return <canvas className="lcd" ref={ref} width={LCD_W} height={LCD_H} style={{ width: LCD_W * scale, height: LCD_H * scale }} />;
}

export function DeviceView() {
  const { editMode, view, frame, light, previewCleared, selection, select, pressed, applied, lastInput } = useApp();
  if (!editMode) return null;
  const synced = applied?.modes.find((m) => m.id === editMode.id);
  const is = (s: Selection) =>
    selection.kind === s.kind && (s.kind !== "key" || (selection.kind === "key" && selection.index === s.index));
  const knobBump = lastInput && lastInput.ev.t === "knob" && Date.now() - lastInput.at < 250;
  const switchPos = view?.switchPos ?? 1;
  return (
    <div className="device">
      <div className="device-row">
        <button className={`part screen ${is({ kind: "screen" }) ? "sel" : ""}`} onClick={() => select({ kind: "screen" })} title="屏幕">
          <LcdPreview frame={previewCleared ? null : frame} scale={1.25} />
          <span className="part-label">屏幕 · 240×135</span>
        </button>
        <div className="keys">
          {editMode.keys.map((k, i) => {
            const changed = synced && JSON.stringify(synced.keys[i]) !== JSON.stringify(k);
            return (
              <button
                key={i}
                className={`part key ${is({ kind: "key", index: i }) ? "sel" : ""} ${pressed.has(`k${i}`) ? "down" : ""}`}
                onClick={() => select({ kind: "key", index: i })}
                title={describeAction(k.action)}
              >
                <span className="key-id">K{i + 1}</span>
                <span className="key-label">{k.label || "—"}</span>
                <span className="key-action">{describeAction(k.action)}</span>
                {changed && <span className="dot" title="未同步" />}
              </button>
            );
          })}
        </div>
        <div className="side">
          <button className={`part knob ${is({ kind: "knob" }) ? "sel" : ""} ${pressed.has("knob") ? "down" : ""}`} onClick={() => select({ kind: "knob" })}>
            <span className={`knob-face ${knobBump ? "bump" : ""}`} />
            <span className="part-label">旋钮 · {view?.knobLevel === "model" ? "选模型" : "选工具"}</span>
          </button>
          <div className={`rec-key ${pressed.has("rec") ? "down" : ""} ${view?.voicePhase === "recording" ? "on" : ""}`} title="Record 语音键：在右侧面板设置语音来源">
            ● Record
          </div>
        </div>
        <button className={`part switch ${is({ kind: "switch" }) ? "sel" : ""}`} onClick={() => select({ kind: "switch" })}>
          <span className="switch-slot">
            <span className="switch-lever" style={{ top: 4 + switchPos * 26 }} />
          </span>
          <span className="switch-names">
            {editMode.switch.map((p, i) => (
              <span key={i} className={i === switchPos ? "on" : ""}>
                <i style={{ background: p.color }} />
                {p.name}
              </span>
            ))}
          </span>
        </button>
      </div>
      <button className={`part lights ${is({ kind: "lights" }) ? "sel" : ""}`} onClick={() => select({ kind: "lights" })} title="灯条">
        <LedStrip cmd={view?.link ? light : null} count={22} />
      </button>
    </div>
  );
}
