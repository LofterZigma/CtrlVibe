import { invoke } from "@tauri-apps/api/core";
import type { Battery, LightCmd, LightEffect, LightState, Link, ScreenFrame, TaskStatus } from "@shared/protocol";
import { tr } from "./i18n";

// —— 配置（与 src-tauri/src/config.rs 对应） ——

export type Mod = "ctrl" | "shift" | "alt" | "meta" | "mod";

export type MacroStep =
  | { type: "key"; mods: Mod[]; key: string }
  | { type: "text"; text: string }
  | { type: "delay"; ms: number };

export type Action =
  | { type: "none" }
  | { type: "key"; key: string }
  | { type: "combo"; mods: Mod[]; key: string }
  | { type: "macro"; steps: MacroStep[] }
  | { type: "launchApp"; path: string; args: string[] }
  | { type: "openUrl"; url: string };

export type ActionType = Action["type"];

export interface KeyBinding {
  label: string;
  action: Action;
}
export interface ModelEntry {
  name: string;
  action: Action;
}
export interface SwitchPosition {
  name: string;
  color: string;
  actions: Action[];
}
export type VoiceRoute = "paste" | "pasteEnter" | "clipboard";
export interface Mode {
  id: string;
  name: string;
  keys: KeyBinding[];
  models: ModelEntry[];
  switch: SwitchPosition[];
  voiceRoute: VoiceRoute;
  onActivate: Action;
}
export interface KnobConfig {
  rotate: "aiTool" | "custom";
  cw: Action;
  ccw: Action;
  press: Action;
}
export interface LightStyle {
  color: string;
  effect: LightEffect;
}
export interface LightsConfig {
  brightness: number;
  idleUsesSwitchColor: boolean;
  lowBatteryAt: number;
  idle: LightStyle;
  processing: LightStyle;
  done: LightStyle;
  error: LightStyle;
  recording: LightStyle;
  lowBattery: LightStyle;
}
export interface ScreenConfig {
  brightness: number;
  clock24h: boolean;
}
export interface Config {
  version: number;
  modes: Mode[];
  knob: KnobConfig;
  lights: LightsConfig;
  screen: ScreenConfig;
}

export type VoiceSource = "ime" | "internal";
export type VoiceMethod = "native" | "hybrid" | "offline";
export interface Settings {
  onboarded: boolean;
  autostart: boolean;
  voice: {
    source: VoiceSource;
    ime: { app: "wechat" | "doubao"; hotkey: string };
    method: VoiceMethod;
    native: { provider: "gemini" | "openaiAudio"; baseUrl: string; model: string };
    asr: { baseUrl: string; model: string; language: string };
    offline: { exePath: string; modelPath: string; language: string };
    holdMs: number;
    maxSecs: number;
  };
  polish: { enabled: boolean; vendor: string; baseUrl: string; model: string; verifiedAt: string | null };
  ui: { language: "zh" | "en"; theme: "light" | "dark" | "system" };
}

// —— 运行状态 ——

export interface DeviceInfo {
  deviceId: string;
  model: string;
  fw: string;
  hw: string;
  configRev: number;
  connectedAt: string;
}

export interface View {
  link: Link | null;
  device: DeviceInfo | null;
  battery: Battery;
  switchPos: number;
  switchName: string;
  activeMode: string;
  activeModel: string;
  knobLevel: "tool" | "model";
  control: "background" | "editing";
  voicePhase: "idle" | "recording" | "processing";
  voiceStatus: TaskStatus;
  voiceMessage: string;
  recSecs: number;
  unsynced: number;
  appliedRev: number;
  lastSync: string | null;
  deviceRevOk: boolean;
}

export type PermId = "bluetooth" | "inputMonitoring" | "accessibility" | "microphone" | "speechRecognition";
export type PermStatus = "granted" | "denied" | "notDetermined" | "notRequired" | "unknown";
export interface Permission {
  id: PermId;
  name: string;
  status: PermStatus;
  affects: string;
  canOpen: boolean;
}

export interface SourceStatus {
  ready: boolean;
  summary: string;
  problems: string[];
  keys: { native: boolean; asr: boolean; polish: boolean };
}

export interface Imported {
  config: Config;
  sourceVersion: number;
  legacy: boolean;
  notes: string[];
  external: string[];
}

export type Slot = "native" | "asr" | "polish";

export type DeviceInput =
  | { t: "key"; id: number; down: boolean }
  | { t: "record"; down: boolean }
  | { t: "knob"; delta: number }
  | { t: "knobPress"; down: boolean }
  | { t: "switch"; pos: number };

export const api = {
  view: () => invoke<View>("get_view"),
  output: () => invoke<[ScreenFrame | null, LightCmd | null]>("get_output"),
  config: () => invoke<{ draft: Config; applied: Config; defaults: Config }>("get_config"),
  setDraft: (config: Config) => invoke<number>("set_draft", { config }),
  revertDraft: () => invoke<Config>("revert_draft"),
  sync: () => invoke<void>("sync_device"),
  setActiveMode: (id: string) => invoke<void>("set_active_mode", { id }),
  setEditing: (editing: boolean) => invoke<void>("set_editing", { editing }),
  reconnect: () => invoke<void>("reconnect"),
  exportConfig: (path: string) => invoke<void>("export_config", { path }),
  importPreview: (path: string) => invoke<Imported>("import_preview", { path }),
  importApply: (path: string) => invoke<number>("import_apply", { path }),
  settings: () => invoke<Settings>("get_settings"),
  setSettings: (settings: Settings) => invoke<Settings>("set_settings", { settings }),
  setSecret: (slot: Slot, value: string) => invoke<void>("set_secret", { slot, value }),
  clearSecret: (slot: Slot) => invoke<void>("clear_secret", { slot }),
  login: (vendor: string, baseUrl: string, model: string, key: string) =>
    invoke<Settings>("account_login", { vendor, baseUrl, model, key }),
  logout: () => invoke<Settings>("account_logout"),
  permissions: () => invoke<Permission[]>("get_permissions"),
  openPermission: (id: PermId) => invoke<void>("open_permission", { id }),
  voiceStatus: () => invoke<SourceStatus>("voice_status"),
  getAutostart: () => invoke<boolean>("get_autostart"),
  setAutostart: (enabled: boolean) => invoke<boolean>("set_autostart", { enabled }),
  testAction: (action: Action, delayMs: number) => invoke<void>("test_action", { action, delayMs }),
  finishOnboarding: () => invoke<void>("finish_onboarding"),
  quit: () => invoke<void>("quit_app"),
  platform: () => invoke<"windows" | "macos" | "linux">("platform"),
};

export function errText(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return JSON.stringify(e);
}

// —— 显示用的文案 ——

export const ACTION_TYPE_LABEL: Record<ActionType, string> = {
  none: tr("不做任何事", "Do nothing"),
  key: tr("单键", "Key"),
  combo: tr("组合键", "Shortcut"),
  macro: tr("宏", "Macro"),
  launchApp: tr("启动应用", "Launch app"),
  openUrl: tr("打开网址", "Open URL"),
};

export const MOD_LABEL: Record<Mod, { win: string; mac: string }> = {
  mod: { win: "Ctrl", mac: "⌘" },
  ctrl: { win: "Ctrl", mac: "⌃" },
  shift: { win: "Shift", mac: "⇧" },
  alt: { win: "Alt", mac: "⌥" },
  meta: { win: "Win", mac: "⌘" },
};

export const ROUTE_LABEL: Record<VoiceRoute, string> = {
  paste: tr("写到光标处", "Type at cursor"),
  pasteEnter: tr("写到光标处并回车发送", "Type at cursor and press Enter"),
  clipboard: tr("只放进剪贴板", "Copy to clipboard only"),
};

let isMac = false;
export function setPlatform(p: string) {
  isMac = p === "macos";
}
export function onMac() {
  return isMac;
}

const KEY_DISPLAY: Record<string, string> = {
  enter: "Enter",
  esc: "Esc",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  pageup: "PgUp",
  pagedown: "PgDn",
};

export function keyName(k: string): string {
  return KEY_DISPLAY[k] ?? (k.length === 1 ? k.toUpperCase() : k.toUpperCase());
}

export function comboText(mods: Mod[], key: string): string {
  const m = mods.map((x) => (isMac ? MOD_LABEL[x].mac : MOD_LABEL[x].win));
  return [...m, keyName(key)].join(isMac ? "" : "+");
}

export function describeAction(a: Action): string {
  switch (a.type) {
    case "none":
      return tr("未设置", "Not set");
    case "key":
      return keyName(a.key);
    case "combo":
      return comboText(a.mods, a.key);
    case "macro":
      return a.steps
        .map((s) => (s.type === "key" ? comboText(s.mods, s.key) : s.type === "text" ? `「${s.text}」` : tr(`等 ${s.ms}ms`, `wait ${s.ms}ms`)))
        .join(" → ");
    case "launchApp":
      return tr(`启动 ${a.path.split(/[\\/]/).pop() || a.path}`, `Launch ${a.path.split(/[\\/]/).pop() || a.path}`);
    case "openUrl":
      return a.url.replace(/^https?:\/\//, "");
  }
}

/** 浏览器键盘事件 → 配置里的键名 */
export function keyFromEvent(e: KeyboardEvent | React.KeyboardEvent): string | null {
  const k = e.key;
  const map: Record<string, string> = {
    Enter: "enter",
    Escape: "esc",
    Tab: "tab",
    " ": "space",
    Backspace: "backspace",
    Delete: "delete",
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Home: "home",
    End: "end",
    PageUp: "pageup",
    PageDown: "pagedown",
  };
  if (map[k]) return map[k];
  if (/^F([1-9]|1[0-9]|20)$/.test(k)) return k.toLowerCase();
  if (["Control", "Shift", "Alt", "Meta"].includes(k)) return null;
  if (e.code.startsWith("Key")) return e.code.slice(3).toLowerCase();
  if (e.code.startsWith("Digit")) return e.code.slice(5);
  if (k.length === 1) return k.toLowerCase();
  return null;
}

export const LIGHT_STATE_LABEL: Record<LightState, string> = {
  idle: tr("空闲", "Idle"),
  processing: tr("处理中", "Processing"),
  done: tr("完成", "Done"),
  error: tr("错误", "Error"),
  recording: tr("录音中", "Recording"),
  lowBattery: tr("低电", "Low battery"),
};

export const LIGHT_EFFECT_LABEL: Record<LightEffect, string> = {
  solid: tr("常亮", "Solid"),
  breath: tr("呼吸", "Breathe"),
  blink: tr("闪烁", "Blink"),
  flow: tr("流水", "Flow"),
  off: tr("熄灭", "Off"),
};
