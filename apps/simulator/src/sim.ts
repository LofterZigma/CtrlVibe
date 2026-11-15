import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import type { Battery, DeviceProfile, InputEvent, LightCmd, Link, ScreenFrame } from "@shared/protocol";

export interface LinkView {
  enabled: boolean;
  connected: boolean;
  host: string | null;
  error: string | null;
}

export interface Snapshot {
  usb: LinkView;
  ble: LinkView;
  active: Link | null;
  battery: Battery;
  switchPos: number;
  drain: boolean;
  deviceId: string;
  model: string;
  fw: string;
  hw: string;
  configRev: number;
  profile: DeviceProfile | null;
}

export interface LogEntry {
  id: number;
  at: number;
  dir: "in" | "out";
  link: Link;
  line: string;
}

export const api = {
  state: () => invoke<Snapshot>("sim_state"),
  setLink: (link: Link, enabled: boolean) => invoke("sim_set_link", { link, enabled }),
  input: (event: InputEvent) => invoke<boolean>("sim_input", { event }),
  setBattery: (level: number) => invoke("sim_set_battery", { level }),
  setDrain: (drain: boolean) => invoke("sim_set_drain", { drain }),
  factoryReset: () => invoke("sim_factory_reset"),
};

const MAX_LOG = 400;

export function useSim() {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const [light, setLight] = useState<LightCmd | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const activeRef = useRef<Link | null>(null);
  const logId = useRef(0);
  const paused = useRef(false);

  useEffect(() => {
    let alive = true;
    const offs: Array<() => void> = [];
    const apply = (s: Snapshot) => {
      // 换了链路或断开时，屏幕和灯效清掉，不保留旧状态
      if (s.active !== activeRef.current) {
        setFrame(null);
        setLight(null);
      }
      activeRef.current = s.active;
      setSnap(s);
    };
    api.state().then((s) => alive && apply(s));
    listen<Snapshot>("sim://state", (e) => apply(e.payload)).then((f) => offs.push(f));
    listen<{ link: Link; payload: ScreenFrame }>("sim://screen", (e) => {
      if (e.payload.link === activeRef.current) setFrame(e.payload.payload);
    }).then((f) => offs.push(f));
    listen<{ link: Link; payload: LightCmd }>("sim://light", (e) => {
      if (e.payload.link === activeRef.current) setLight(e.payload.payload);
    }).then((f) => offs.push(f));
    listen<Omit<LogEntry, "id" | "at">>("sim://log", (e) => {
      if (paused.current) return;
      const entry = { ...e.payload, id: ++logId.current, at: Date.now() };
      setLog((l) => (l.length >= MAX_LOG ? [...l.slice(l.length - MAX_LOG + 1), entry] : [...l, entry]));
    }).then((f) => offs.push(f));
    return () => {
      alive = false;
      offs.forEach((f) => f());
    };
  }, []);

  return {
    snap,
    frame,
    light,
    log,
    clearLog: () => setLog([]),
    setPaused: (p: boolean) => (paused.current = p),
  };
}

/** requestAnimationFrame 驱动的时间戳，用来画动画 */
export function useTick(): number {
  const [t, setT] = useState(() => performance.now());
  useEffect(() => {
    let id = 0;
    const loop = (now: number) => {
      setT(now);
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, []);
  return t;
}
