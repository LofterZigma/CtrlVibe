import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useMemo, useRef, useState } from "react";
import type { InputEvent, LightCmd } from "@shared/protocol";
import { LIGHT_EFFECT_LABEL, LIGHT_STATE_LABEL } from "@shared/protocol";
import { hexToRgb } from "@shared/lights";
import { KeyCap, Knob, Lcd, LightBar, RecordKey, StatusLed, ToggleSwitch, UsbPort } from "./device";
import { api, useSim, useTick, type Snapshot } from "./sim";

const KEY_SHORTCUTS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/** 键帽排布（参照产品图）：第三行中间是 Record。K9 在实体键盘上没有单独的键帽，可在右侧面板或按 9 触发 */
const GRID: (number | "rec")[] = [0, 1, 2, 3, 4, 5, 6, "rec", 7];

export function App() {
  const { snap, frame, light, log, clearLog, setPaused } = useSim();
  const tick = useTick();
  const [noFocus, setNoFocus] = useState(true);
  const [onTop, setOnTop] = useState(false);
  const [scale, setScale] = useState(1);
  const [extDown, setExtDown] = useState<Record<string, boolean>>({});
  const [nudge, setNudge] = useState({ id: 0, n: 0 });
  const [lastSend, setLastSend] = useState<{ ok: boolean; at: number } | null>(null);

  const send = (event: InputEvent) =>
    api.input(event).then((ok) => setLastSend({ ok, at: Date.now() }));

  // 键盘断开电脑时，固件自己用存储里的档位颜色慢呼吸
  const effectiveLight: LightCmd = useMemo(() => {
    if (light) return light;
    const mode = snap?.profile?.modes.find((m) => m.name === snap.profile?.activeMode) ?? snap?.profile?.modes[0];
    const color = mode?.switchColors[snap?.switchPos ?? 0] ?? "#94a3b8";
    return { state: "idle", color, effect: "breath", brightness: 18 };
  }, [light, snap]);

  // 获得焦点时（关掉「不抢焦点」后）可以用电脑键盘操作
  const sendRef = useRef(send);
  sendRef.current = send;
  const snapRef = useRef<Snapshot | null>(snap);
  snapRef.current = snap;
  useEffect(() => {
    const held = new Set<string>();
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      const k = e.key.toLowerCase();
      if (held.has(k)) return;
      const idx = KEY_SHORTCUTS.indexOf(k);
      if (idx >= 0) {
        held.add(k);
        setExtDown((d) => ({ ...d, [`k${idx}`]: true }));
        sendRef.current({ t: "key", id: idx, down: true });
      } else if (k === " ") {
        e.preventDefault();
        held.add(k);
        setExtDown((d) => ({ ...d, rec: true }));
        sendRef.current({ t: "record", down: true });
      } else if (k === "arrowleft" || k === "arrowright") {
        const n = k === "arrowright" ? 1 : -1;
        setNudge((v) => ({ id: v.id + 1, n }));
        sendRef.current({ t: "knob", delta: n });
      } else if (k === "enter") {
        held.add(k);
        sendRef.current({ t: "knobPress", down: true });
      } else if (k === "arrowup" || k === "arrowdown") {
        const cur = snapRef.current?.switchPos ?? 1;
        const pos = Math.max(0, Math.min(2, cur + (k === "arrowdown" ? 1 : -1)));
        if (pos !== cur) sendRef.current({ t: "switch", pos });
      }
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (!held.delete(k)) return;
      const idx = KEY_SHORTCUTS.indexOf(k);
      if (idx >= 0) {
        setExtDown((d) => ({ ...d, [`k${idx}`]: false }));
        sendRef.current({ t: "key", id: idx, down: false });
      } else if (k === " ") {
        setExtDown((d) => ({ ...d, rec: false }));
        sendRef.current({ t: "record", down: false });
      } else if (k === "enter") {
        sendRef.current({ t: "knobPress", down: false });
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  useEffect(() => {
    getCurrentWindow().setFocusable(!noFocus).catch(() => {});
  }, [noFocus]);
  useEffect(() => {
    getCurrentWindow().setAlwaysOnTop(onTop).catch(() => {});
  }, [onTop]);

  if (!snap) return <div className="loading">固件启动中…</div>;

  const profileMode = snap.profile?.modes.find((m) => m.name === snap.profile?.activeMode) ?? snap.profile?.modes[0];
  const recording = frame?.bottom.rec === "recording";
  const bleLed = !snap.ble.enabled ? null : "#60a5fa";
  const [lr, lg, lb] = hexToRgb(effectiveLight.color);
  const ringColor = `rgba(${lr},${lg},${lb},${0.25 + 0.6 * (effectiveLight.brightness / 100)})`;
  const chargeLed = snap.usb.enabled ? (snap.battery.level >= 100 ? "#4ade80" : "#fb923c") : snap.battery.level <= 15 ? "#ef4444" : null;

  return (
    <div className="app">
      <main className="stage">
        <div className="device-wrap" style={{ zoom: scale }}>
          <div className="device">
            <UsbPort plugged={snap.usb.enabled} onToggle={() => api.setLink("usb", !snap.usb.enabled)} />
            <div className="device-top">
              <div className="keygrid">
                {GRID.map((slot) =>
                  slot === "rec" ? (
                    <RecordKey
                      key="rec"
                      recording={recording}
                      external={!!extDown.rec}
                      onDown={() => send({ t: "record", down: true })}
                      onUp={() => send({ t: "record", down: false })}
                    />
                  ) : (
                    <KeyCap
                      key={slot}
                      index={slot}
                      synced={profileMode?.keyLabels[slot]}
                      external={!!extDown[`k${slot}`]}
                      onDown={() => send({ t: "key", id: slot, down: true })}
                      onUp={() => send({ t: "key", id: slot, down: false })}
                    />
                  ),
                )}
              </div>
              <div className="col-right">
                <Lcd frame={snap.active ? frame : null} tick={tick} width={236} />
                <Knob
                  nudge={nudge}
                  ring={ringColor}
                  onTurn={(delta) => send({ t: "knob", delta })}
                  onPress={(down) => send({ t: "knobPress", down })}
                />
                <ToggleSwitch pos={snap.switchPos} names={profileMode?.switchNames ?? []} onChange={(pos) => send({ t: "switch", pos })} />
              </div>
            </div>
            <div className="device-front">
              <LightBar cmd={effectiveLight} tick={tick} />
              <div className="device-leds">
                <StatusLed color={chargeLed} blink={!snap.usb.enabled && snap.battery.level <= 15} title="电源 / 充电指示灯" />
                <StatusLed color={bleLed} blink={snap.ble.enabled && !snap.ble.connected} title="蓝牙指示灯：闪烁为等待连接，常亮为已连接" />
              </div>
            </div>
          </div>
        </div>
        <div className="stage-hint">
          {lastSend && !lastSend.ok && Date.now() - lastSend.at < 2500 ? (
            <span className="warn">键盘没有连上电脑，这次操作没有送出</span>
          ) : noFocus ? (
            <span>窗口设为不抢焦点：点模拟器按键时，文字会写进你之前所在的窗口</span>
          ) : (
            <span>快捷键：1–9 按键 · 空格 Record（按住说话）· ←/→ 旋钮 · 回车 按旋钮 · ↑/↓ 拨杆</span>
          )}
        </div>
      </main>
      <Panel
        snap={snap}
        light={light}
        log={log}
        clearLog={clearLog}
        setPaused={setPaused}
        noFocus={noFocus}
        setNoFocus={setNoFocus}
        onTop={onTop}
        setOnTop={setOnTop}
        scale={scale}
        setScale={setScale}
      />
    </div>
  );
}

function linkText(name: string, v: Snapshot["usb"], offText: string) {
  if (!v.enabled) return `${name}：${offText}`;
  if (v.error) return `${name}：${v.error}`;
  if (!v.connected) return `${name}：等待电脑连接`;
  return `${name}：已连接${v.host ? ` · ${v.host}` : ""}`;
}

function Panel(props: {
  snap: Snapshot;
  light: LightCmd | null;
  log: ReturnType<typeof useSim>["log"];
  clearLog: () => void;
  setPaused: (p: boolean) => void;
  noFocus: boolean;
  setNoFocus: (v: boolean) => void;
  onTop: boolean;
  setOnTop: (v: boolean) => void;
  scale: number;
  setScale: (v: number) => void;
}) {
  const { snap, light, log } = props;
  const [hideNoise, setHideNoise] = useState(true);
  const [paused, setPausedState] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const shown = hideNoise ? log.filter((l) => !/"t":"(ack|ping|pong)"/.test(l.line)) : log;
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [shown.length]);

  return (
    <aside className="panel">
      <section>
        <h3>链路</h3>
        <div className="row">
          <button className={snap.usb.enabled ? "on" : ""} onClick={() => api.setLink("usb", !snap.usb.enabled)}>
            {snap.usb.enabled ? "拔出 USB 线" : "插入 USB 线"}
          </button>
          <button className={snap.ble.enabled ? "on" : ""} onClick={() => api.setLink("ble", !snap.ble.enabled)}>
            {snap.ble.enabled ? "关闭蓝牙" : "打开蓝牙"}
          </button>
        </div>
        <p className="mono small">{linkText("USB", snap.usb, "未插线")}</p>
        <p className="mono small">{linkText("蓝牙", snap.ble, "已关闭")}</p>
        <p className="small">
          正在使用：<b>{snap.active === "usb" ? "USB" : snap.active === "ble" ? "蓝牙" : "无（屏幕显示未连接）"}</b>
        </p>
      </section>

      <section>
        <h3>电池</h3>
        <div className="row">
          <input
            type="range"
            min={0}
            max={100}
            value={snap.battery.level}
            onChange={(e) => api.setBattery(Number(e.target.value))}
          />
          <span className="mono">{snap.battery.level}%</span>
          <span className="small">{snap.battery.charging ? "充电中" : snap.usb.enabled ? "已充满" : "电池供电"}</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={snap.drain} onChange={(e) => api.setDrain(e.target.checked)} />
          模拟耗电（未插线时每 3 秒掉 1%，到 0 关蓝牙）
        </label>
      </section>

      <section>
        <h3>当前灯效</h3>
        {light ? (
          <p className="small">
            <i className="swatch" style={{ background: light.color }} />
            {LIGHT_STATE_LABEL[light.state]} · {LIGHT_EFFECT_LABEL[light.effect]} · 亮度 {light.brightness}%
          </p>
        ) : (
          <p className="small muted">电脑没有下发灯效，按存储里的档位颜色低亮呼吸</p>
        )}
      </section>

      <section>
        <h3>设备信息</h3>
        <dl className="kv">
          <dt>型号</dt>
          <dd>{snap.model}</dd>
          <dt>序列号</dt>
          <dd className="mono">{snap.deviceId}</dd>
          <dt>固件</dt>
          <dd className="mono">{snap.fw}</dd>
          <dt>硬件</dt>
          <dd className="mono">{snap.hw}</dd>
          <dt>屏幕</dt>
          <dd>1.14″ LCD 240×135</dd>
        </dl>
      </section>

      <section>
        <h3>板载配置</h3>
        {snap.profile ? (
          <>
            <p className="small">
              版本 <b className="mono">rev {snap.configRev}</b> · 当前模式 <b>{snap.profile.activeMode}</b> · 灯亮度{" "}
              {snap.profile.lightBrightness}% · 屏亮度 {snap.profile.screenBrightness}%
            </p>
            <div className="profile">
              {snap.profile.modes.map((m) => (
                <details key={m.name}>
                  <summary>{m.name}</summary>
                  <ol className="small">
                    {m.keyLabels.map((l, i) => (
                      <li key={i}>{l || "（未设置）"}</li>
                    ))}
                  </ol>
                  <p className="small">
                    拨杆：
                    {m.switchNames.map((n, i) => (
                      <span key={i} className="chip">
                        <i className="swatch" style={{ background: m.switchColors[i] }} />
                        {n}
                      </span>
                    ))}
                  </p>
                </details>
              ))}
            </div>
          </>
        ) : (
          <p className="small muted">还没有同步过配置（rev 0）</p>
        )}
        <button className="danger" onClick={() => api.factoryReset()}>
          恢复出厂（清空板载配置）
        </button>
      </section>

      <section>
        <h3>模拟器窗口</h3>
        <label className="check">
          <input type="checkbox" checked={props.noFocus} onChange={(e) => props.setNoFocus(e.target.checked)} />
          不抢焦点（像真键盘一样，文字写进别的窗口）
        </label>
        <label className="check">
          <input type="checkbox" checked={props.onTop} onChange={(e) => props.setOnTop(e.target.checked)} />
          窗口置顶
        </label>
        <div className="row small">
          机身大小
          {[0.8, 1, 1.2].map((s) => (
            <button key={s} className={props.scale === s ? "on" : ""} onClick={() => props.setScale(s)}>
              {s}×
            </button>
          ))}
        </div>
      </section>

      <section>
        <h3>没有键帽的按键</h3>
        <p className="small muted">产品图上 Record 占了一个键位，第 9 个可编程键（K9）没有键帽，用这个按钮或数字键 9 触发。</p>
        <HoldButton label="K9" onDown={() => api.input({ t: "key", id: 8, down: true })} onUp={() => api.input({ t: "key", id: 8, down: false })} />
      </section>

      <section className="grow">
        <h3>
          协议日志
          <span className="spacer" />
          <label className="check inline">
            <input type="checkbox" checked={hideNoise} onChange={(e) => setHideNoise(e.target.checked)} />
            隐藏应答
          </label>
          <button
            className="mini"
            onClick={() => {
              setPausedState(!paused);
              props.setPaused(!paused);
            }}
          >
            {paused ? "继续" : "暂停"}
          </button>
          <button className="mini" onClick={props.clearLog}>
            清空
          </button>
        </h3>
        <div className="log mono" ref={logRef}>
          {shown.map((l) => (
            <div key={l.id} className={`log-${l.dir}`}>
              <span className="log-meta">
                {new Date(l.at).toLocaleTimeString("zh-CN", { hour12: false })} {l.dir === "in" ? "⇣" : "⇡"}
                {l.link === "usb" ? "USB" : "BLE"}
              </span>{" "}
              {l.line}
            </div>
          ))}
        </div>
      </section>
    </aside>
  );
}

function HoldButton({ label, onDown, onUp }: { label: string; onDown: () => void; onUp: () => void }) {
  const held = useRef(false);
  const up = () => {
    if (!held.current) return;
    held.current = false;
    onUp();
  };
  return (
    <button
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        held.current = true;
        onDown();
      }}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {label}
    </button>
  );
}
