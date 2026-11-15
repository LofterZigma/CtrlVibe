// K9 键盘本体的各个部件。外观参照产品渲染图：深色铝合金机身、3×3 键帽、右上彩屏、旋钮带灯圈、横向三档拨杆、前沿灯条。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { drawLcd, LCD_H, LCD_W } from "@shared/lcd";
import { hexToRgb, ledLevel } from "@shared/lights";
import type { LightCmd, ScreenFrame } from "@shared/protocol";

// —— 屏幕 ——

export function Lcd({ frame, tick, width }: { frame: ScreenFrame | null; tick: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1)) * (width / LCD_W);
  const pw = Math.round(LCD_W * dpr);
  const ph = Math.round(LCD_H * dpr);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) drawLcd(ctx, frame, tick);
  }, [frame, tick, pw]);
  return (
    <div className="lcd-bezel" title="1.14 英寸 IPS LCD · 240×135">
      <canvas ref={ref} width={pw} height={ph} style={{ width, height: (width * LCD_H) / LCD_W }} className="lcd" />
      <span className="lcd-glare" />
    </div>
  );
}

// —— 灯条（前沿一整条柔光） ——

export function LightBar({ cmd, tick }: { cmd: LightCmd; tick: number }) {
  const [r, g, b] = hexToRgb(cmd.color);
  const k = ledLevel(cmd, tick, 0, 1);
  // 流水效果：亮点沿灯条移动
  const flowPos = cmd.effect === "flow" ? ((tick / 18) % 140) - 20 : 50;
  const core = `rgba(${r},${g},${b},${0.2 + 0.8 * k})`;
  const bg =
    cmd.effect === "flow"
      ? `radial-gradient(ellipse 30% 100% at ${flowPos}% 50%, rgba(255,255,255,${0.7 * k}), ${core} 40%, rgba(${r},${g},${b},${0.25 * k}) 100%)`
      : `linear-gradient(90deg, rgba(${r},${g},${b},${0.25 * k}), ${core} 18%, rgba(${Math.min(255, r + 90)},${Math.min(255, g + 90)},${Math.min(255, b + 90)},${k}) 50%, ${core} 82%, rgba(${r},${g},${b},${0.25 * k}))`;
  return (
    <div className="lightbar-slot" title={`灯条：${cmd.state} · ${cmd.color} · ${cmd.effect}`}>
      <div className="lightbar" style={{ background: bg, boxShadow: k > 0.04 ? `0 0 ${14 + 30 * k}px ${5 + 8 * k}px rgba(${r},${g},${b},${0.65 * k}), 0 -6px 30px rgba(${r},${g},${b},${0.25 * k})` : "none" }} />
    </div>
  );
}

// —— 键帽 ——

function usePress(onDown: () => void, onUp: () => void) {
  const [down, setDown] = useState(false);
  const downRef = useRef(false);
  const release = () => {
    if (!downRef.current) return;
    downRef.current = false;
    setDown(false);
    onUp();
  };
  return {
    down,
    handlers: {
      onPointerDown: (e: React.PointerEvent) => {
        if (e.button !== 0) return;
        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
        downRef.current = true;
        setDown(true);
        onDown();
      },
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    },
  };
}

const I = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

/** 键帽上印的图标和字。实体键帽是固定印字的，配置里改的名称只影响电脑端显示 */
export const KEYCAPS: { legend: string; icon: ReactNode }[] = [
  { legend: "代码生成", icon: I(<path d="M9 7l-5 5 5 5M15 7l5 5-5 5M13 5l-2 14" />) },
  { legend: "优化重构", icon: I(<path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6zM19 14l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8zM5 15l.6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6z" />) },
  { legend: "修复 Bug", icon: I(<path d="M8 6l1.5 1.5M16 6l-1.5 1.5M7 12H4M20 12h-3M7 17l-2.5 1.5M17 17l2.5 1.5M12 8a5 5 0 0 1 5 5v1a5 5 0 0 1-10 0v-1a5 5 0 0 1 5-5zM12 11v7" />) },
  { legend: "解释代码", icon: I(<path d="M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 15h5M10 18h3" />) },
  { legend: "终端命令", icon: I(<path d="M5 7l5 5-5 5M12 17h7" />) },
  { legend: "Git", icon: I(<path d="M7 4v10M7 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM17 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM17 10c0 4-10 2-10 4" />) },
  { legend: "提问", icon: I(<path d="M4 6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H10l-5 4v-4a3 3 0 0 1-1-2.2zM9 10h.01M12 10h.01M15 10h.01" />) },
  { legend: "执行", icon: I(<path d="M13 2L4 14h7l-1 8 9-12h-7z" />) },
  { legend: "撤销", icon: I(<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />) },
];

export function KeyCap({
  index,
  synced,
  external,
  onDown,
  onUp,
}: {
  index: number;
  /** 电脑同步来的按键名称 */
  synced?: string;
  external: boolean;
  onDown: () => void;
  onUp: () => void;
}) {
  const { down, handlers } = usePress(onDown, onUp);
  const cap = KEYCAPS[index];
  return (
    <button
      className={`keycap ${down || external ? "down" : ""}`}
      title={`K${index + 1}${synced ? ` · ${synced}` : ""}`}
      {...handlers}
    >
      <span className="keycap-top">
        {cap.icon}
        <span className="keycap-legend">{cap.legend}</span>
      </span>
    </button>
  );
}

export function RecordKey({ recording, external, onDown, onUp }: { recording: boolean; external: boolean; onDown: () => void; onUp: () => void }) {
  const { down, handlers } = usePress(onDown, onUp);
  return (
    <button className={`keycap record ${down || external ? "down" : ""} ${recording ? "rec-on" : ""}`} title="Record 语音键" {...handlers}>
      <span className="keycap-top">
        <span className="rec-dot" />
        <span className="keycap-legend">Record</span>
      </span>
    </button>
  );
}

// —— 旋钮 ——

const DETENT = 18; // 一圈 20 格

export function Knob({
  onTurn,
  onPress,
  nudge,
  ring,
}: {
  onTurn: (delta: number) => void;
  onPress: (down: boolean) => void;
  /** 键盘快捷键转动旋钮时只转动画，事件由调用方发 */
  nudge: { id: number; n: number };
  /** 灯圈颜色 */
  ring: string;
}) {
  const [angle, setAngle] = useState(0);
  const [pressed, setPressed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ last: number; acc: number; moved: boolean } | null>(null);
  const wheelAcc = useRef(0);

  useEffect(() => {
    if (nudge.id > 0) setAngle((a) => a + nudge.n * DETENT);
  }, [nudge]);

  const pointerAngle = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI;
  };
  const step = (n: number) => {
    setAngle((a) => a + n * DETENT);
    onTurn(n);
  };

  return (
    <div className="knob-wrap">
      <div className="knob-ring" style={{ boxShadow: `0 0 0 2px ${ring}, 0 0 14px 2px ${ring}` }} />
      <div
        ref={ref}
        className={`knob ${pressed ? "down" : ""}`}
        title="拖动旋转或滚动滚轮；单击按下"
        onWheel={(e) => {
          wheelAcc.current += e.deltaY;
          while (Math.abs(wheelAcc.current) >= 40) {
            const n = wheelAcc.current > 0 ? 1 : -1;
            wheelAcc.current -= n * 40;
            step(n);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { last: pointerAngle(e), acc: 0, moved: false };
          setPressed(true);
        }}
        onPointerMove={(e) => {
          const d0 = drag.current;
          if (!d0) return;
          const now = pointerAngle(e);
          let d = now - d0.last;
          if (d > 180) d -= 360;
          if (d < -180) d += 360;
          d0.last = now;
          d0.acc += d;
          while (Math.abs(d0.acc) >= DETENT) {
            const n = d0.acc > 0 ? 1 : -1;
            d0.acc -= n * DETENT;
            d0.moved = true;
            setPressed(false);
            step(n);
          }
        }}
        onPointerUp={() => {
          const d0 = drag.current;
          drag.current = null;
          setPressed(false);
          // 没有转动就松开，算一次按下
          if (d0 && !d0.moved) {
            onPress(true);
            setTimeout(() => onPress(false), 60);
          }
        }}
        onPointerCancel={() => {
          drag.current = null;
          setPressed(false);
        }}
      >
        <div className="knob-face" style={{ transform: `rotate(${angle}deg)` }}>
          <span className="knob-mark" />
        </div>
      </div>
      <div className="knob-buttons">
        <button onClick={() => step(-1)} title="逆时针一格">⟲</button>
        <button onClick={() => step(1)} title="顺时针一格">⟳</button>
      </div>
    </div>
  );
}

// —— 三档拨杆（横向 P1 / P2 / P3） ——

export function ToggleSwitch({ pos, names, onChange }: { pos: number; names: string[]; onChange: (pos: number) => void }) {
  return (
    <div className="toggle">
      <div className="toggle-slot">
        {[0, 1, 2].map((p) => (
          <button key={p} className="toggle-stop" onClick={() => onChange(p)} aria-label={`P${p + 1}`} title={names[p] ? `P${p + 1} · ${names[p]}` : `P${p + 1}`} />
        ))}
        <span className="toggle-lever" style={{ left: `${10 + pos * 30}px` }} />
      </div>
      <div className="toggle-labels">
        {[0, 1, 2].map((p) => (
          <button key={p} className={p === pos ? "on" : ""} onClick={() => onChange(p)}>
            P{p + 1}
          </button>
        ))}
      </div>
    </div>
  );
}

// —— 背面 USB-C 口 ——

export function UsbPort({ plugged, onToggle }: { plugged: boolean; onToggle: () => void }) {
  return (
    <button className={`usb-port ${plugged ? "plugged" : ""}`} onClick={onToggle} title={plugged ? "点击拔出 USB 线" : "点击插入 USB 线"}>
      <span className="usb-cable" />
      <span className="usb-plug" />
      <span className="usb-socket" />
    </button>
  );
}

export function StatusLed({ color, blink, title }: { color: string | null; blink?: boolean; title: string }) {
  return <span className={`status-led ${blink ? "blink" : ""}`} title={title} style={{ background: color ?? "#2a2d33", boxShadow: color ? `0 0 6px ${color}` : "none" }} />;
}
