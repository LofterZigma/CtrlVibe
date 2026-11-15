// K9 键盘本体的各个部件
import { useEffect, useRef, useState } from "react";
import { drawLcd, LCD_H, LCD_W } from "@shared/lcd";
import { ledCss } from "@shared/lights";
import type { LightCmd, ScreenFrame } from "@shared/protocol";

export function Lcd({ frame, tick, scale }: { frame: ScreenFrame | null; tick: number; scale: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (ctx) drawLcd(ctx, frame, tick);
  }, [frame, tick]);
  return (
    <div className="lcd-bezel" title="1.14 英寸 IPS LCD · 240×135">
      <canvas
        ref={ref}
        width={LCD_W}
        height={LCD_H}
        style={{ width: LCD_W * scale, height: LCD_H * scale }}
        className="lcd"
      />
    </div>
  );
}

export const LED_COUNT = 18;

export function LightBar({ cmd, tick }: { cmd: LightCmd; tick: number }) {
  return (
    <div className="lightbar" title={`灯条：${cmd.state} · ${cmd.color} · ${cmd.effect}`}>
      {Array.from({ length: LED_COUNT }, (_, i) => {
        const { color, glow } = ledCss(cmd, tick, i, LED_COUNT);
        return <span key={i} className="led" style={{ background: color, boxShadow: glow }} />;
      })}
    </div>
  );
}

interface PressProps {
  onDown: () => void;
  onUp: () => void;
}

/** 按下/松开都要上报，鼠标移出按键也算松开 */
function usePress({ onDown, onUp }: PressProps) {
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
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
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

export function KeyCap({
  index,
  label,
  external,
  onDown,
  onUp,
}: {
  index: number;
  label?: string;
  external: boolean;
  onDown: () => void;
  onUp: () => void;
}) {
  const { down, handlers } = usePress({ onDown, onUp });
  return (
    <button className={`keycap ${down || external ? "down" : ""}`} {...handlers}>
      <span className="keycap-top">
        <span className="keycap-id">K{index + 1}</span>
        {label && <span className="keycap-label">{label}</span>}
      </span>
    </button>
  );
}

export function RecordKey({
  recording,
  external,
  onDown,
  onUp,
}: {
  recording: boolean;
  external: boolean;
  onDown: () => void;
  onUp: () => void;
}) {
  const { down, handlers } = usePress({ onDown, onUp });
  return (
    <button className={`keycap record ${down || external ? "down" : ""} ${recording ? "rec-on" : ""}`} {...handlers}>
      <span className="keycap-top">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
          <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
          <path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" />
        </svg>
        <span className="keycap-id">Record</span>
      </span>
      <span className="rec-ring" />
    </button>
  );
}

const DETENT = 18; // 一圈 20 格

export function Knob({
  onTurn,
  onPress,
  nudge,
}: {
  onTurn: (delta: number) => void;
  onPress: (down: boolean) => void;
  /** 键盘快捷键转动旋钮时只转动画，事件由调用方发 */
  nudge: { id: number; n: number };
}) {
  const [angle, setAngle] = useState(0);
  const [pressed, setPressed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ last: number; acc: number } | null>(null);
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
      <div
        ref={ref}
        className="knob"
        style={{ transform: `rotate(${angle}deg)` }}
        title="拖动外圈或滚动鼠标滚轮旋转，按中心按下"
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
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          drag.current = { last: pointerAngle(e), acc: 0 };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const now = pointerAngle(e);
          let d = now - drag.current.last;
          if (d > 180) d -= 360;
          if (d < -180) d += 360;
          drag.current.last = now;
          drag.current.acc += d;
          while (Math.abs(drag.current.acc) >= DETENT) {
            const n = drag.current.acc > 0 ? 1 : -1;
            drag.current.acc -= n * DETENT;
            step(n);
          }
        }}
        onPointerUp={() => (drag.current = null)}
        onLostPointerCapture={() => (drag.current = null)}
      >
        {Array.from({ length: 20 }, (_, i) => (
          <span key={i} className="knurl" style={{ transform: `rotate(${i * DETENT}deg)` }} />
        ))}
        <span className="knob-mark" />
        <button
          className={`knob-cap ${pressed ? "down" : ""}`}
          title="按下旋钮"
          onPointerDown={(e) => {
            e.stopPropagation();
            if (e.button !== 0) return;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            setPressed(true);
            onPress(true);
          }}
          onPointerUp={(e) => {
            e.stopPropagation();
            if (!pressed) return;
            setPressed(false);
            onPress(false);
          }}
        />
      </div>
      <div className="knob-buttons">
        <button onClick={() => step(-1)} title="逆时针一格">⟲</button>
        <button onClick={() => step(1)} title="顺时针一格">⟳</button>
      </div>
    </div>
  );
}

export function ToggleSwitch({
  pos,
  names,
  colors,
  onChange,
}: {
  pos: number;
  names: string[];
  colors: string[];
  onChange: (pos: number) => void;
}) {
  return (
    <div className="toggle" title="三档拨杆">
      <div className="toggle-slot">
        {[0, 1, 2].map((p) => (
          <button key={p} className="toggle-stop" onClick={() => onChange(p)} aria-label={`拨到第 ${p + 1} 档`} />
        ))}
        <span className="toggle-lever" style={{ top: `${6 + pos * 34}px` }} />
      </div>
      <div className="toggle-labels">
        {[0, 1, 2].map((p) => (
          <button key={p} className={`toggle-label ${p === pos ? "on" : ""}`} onClick={() => onChange(p)}>
            <i style={{ background: colors[p] ?? "#64748b" }} />
            {names[p] ?? `档 ${p + 1}`}
          </button>
        ))}
      </div>
    </div>
  );
}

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
  return <span className={`status-led ${blink ? "blink" : ""}`} title={title} style={{ background: color ?? "#1f2430", boxShadow: color ? `0 0 6px ${color}` : "none" }} />;
}
