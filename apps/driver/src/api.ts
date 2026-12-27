import { invoke } from "@tauri-apps/api/core";
import type { Battery, LightCmd, LightEffect, LightState, Link, Logo, ScreenFrame, TaskStatus } from "@shared/protocol";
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
/** 按住组合键期间，某个键改为执行的动作 */
export interface ChordThen {
  key: number;
  action: Action;
}
/** 组合键：keys 为 0 起编号的键位（K1 = 0） */
export interface Chord {
  keys: number[];
  label: string;
  action: Action;
  then: ChordThen[];
}
export interface Mode {
  id: string;
  name: string;
  keys: KeyBinding[];
  models: ModelEntry[];
  switch: SwitchPosition[];
  voiceRoute: VoiceRoute;
  onActivate: Action;
  chords: Chord[];
  /** 小屏幕上模式名左侧的标志：内置 / 不显示 / 自定义图片 */
  logo: Logo;
  /** 自定义图片：24×24 RGB565 小端字节的 base64，空表示没有 */
  icon: string;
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
  /** 空闲多少分钟后熄灭灯条；0 = 不熄灭 */
  autoOffMin: number;
  idle: LightStyle;
  processing: LightStyle;
  done: LightStyle;
  error: LightStyle;
  recording: LightStyle;
  lowBattery: LightStyle;
}
/** 屏幕最下面一行空闲时显示什么（与 config.rs 的 BottomLine 对应） */
export type BottomLine = "record" | "codexQuota" | "codexUsage" | "claudeUsage" | "custom";
export interface ScreenConfig {
  brightness: number;
  clock24h: boolean;
  bottom: BottomLine;
  /** bottom 为 custom 时的文字，可用 {codex5h} {codexWeek} {codexReset} {codexToday} {claudeToday} */
  bottomText: string;
  /** 键盘右下角用哪只自定义宠物（pets/<id>）；空表示用固件自带的小宠物 */
  petId?: string;
}
export interface Config {
  version: number;
  modes: Mode[];
  knob: KnobConfig;
  lights: LightsConfig;
  screen: ScreenConfig;
}

export type VoiceSource = "ime" | "internal";
export type VoiceMethod = "native" | "hybrid" | "offline" | "apple";
export interface Settings {
  onboarded: boolean;
  autostart: boolean;
  voice: {
    source: VoiceSource;
    ime: { app: "wechat" | "doubao"; action: Action; hold: boolean };
    method: VoiceMethod;
    native: { provider: "gemini" | "openaiAudio"; baseUrl: string; model: string };
    asr: { baseUrl: string; model: string; language: string };
    offline: { exePath: string; modelPath: string; language: string };
    holdMs: number;
    maxSecs: number;
    autoSend: boolean;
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

export type PermId = "bluetooth" | "inputMonitoring" | "accessibility";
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

/** Codex 宠物的动画状态（官方 animation-rows.md），行号固定 */
export type PetStateName =
  | "idle"
  | "running-right"
  | "running-left"
  | "waving"
  | "jumping"
  | "failed"
  | "waiting"
  | "running"
  | "review";

export interface PetState {
  name: PetStateName;
  row: number;
  frames: number;
  /** 每帧时长，长度等于 frames */
  durationsMs: number[];
}

/** 已导入的宠物（与 src-tauri/src/pet.rs 的 PetInfo 对应）。图集固定 8 列 × 11 行，每格 192×208 */
export interface PetInfo {
  id: string;
  name: string;
  description: string;
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  states: PetState[];
  /** 规整时修正过的问题（缩放过、没用到的格子有残留等） */
  warnings: string[];
  importedAt: string;
  /** 只在解析预览时有：缩小后的图集（data URL） */
  preview?: string;
}

export type DeviceInput =
  | { t: "key"; id: number; down: boolean }
  | { t: "record"; down: boolean }
  | { t: "knob"; delta: number }
  | { t: "knobPress"; down: boolean }
  | { t: "switch"; pos: number };

/** 识别到的键盘（与 src-tauri/src/device.rs 的 DeviceEntry 对应） */
export interface DeviceEntry {
  /** usb:COM16、ble:<外设 id>、sim:usb、sim:ble */
  key: string;
  link: Link;
  name: string;
  detail: string;
  connected: boolean;
}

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
  /** scanBle 为 true 时会扫约 3 秒蓝牙 */
  deviceList: (scanBle: boolean) => invoke<DeviceEntry[]>("device_list", { scanBle }),
  /** key 传 null 回到自动选择（USB 优先） */
  connectDevice: (key: string | null) => invoke<void>("connect_device", { key }),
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
  petInspect: (path: string) => invoke<PetInfo>("pet_inspect", { path }),
  petImport: (path: string) => invoke<PetInfo>("pet_import", { path }),
  petList: () => invoke<PetInfo[]>("pet_list"),
  petSheet: (id: string) => invoke<string>("pet_sheet", { id }),
  petDelete: (id: string) => invoke<void>("pet_delete", { id }),
  petCodexList: () => invoke<string[]>("pet_codex_list"),
  flashPlan: (path: string) => invoke<FlashPlan>("flash_plan", { path }),
  flashRun: (path: string, mode: FlashMode) => invoke<void>("flash_run", { path, mode }),
  esptoolDownload: () => invoke<string>("esptool_download"),
  esptoolStatus: () => invoke<boolean>("esptool_status"),
  esptoolVerify: () => invoke<string>("esptool_verify"),
  esptoolDelete: () => invoke<void>("esptool_delete"),
  /** 一键下载 whisper ggml 模型（ggml-tiny / ggml-base），返回保存的绝对路径 */
  whisperModelDownload: (model: "ggml-tiny" | "ggml-base") => invoke<string>("whisper_model_download", { model }),
  /** 各模型是否已完整下载 */
  whisperModels: () => invoke<{ name: string; installed: boolean; path: string }[]>("whisper_models"),
  whisperModelDelete: (model: "ggml-tiny" | "ggml-base") => invoke<void>("whisper_model_delete", { model }),
};

/** whisper 模型下载进度事件 */
export interface WhisperDlProgress {
  model: string;
  done: number;
  total: number;
  source: string;
}

// —— 开发者：刷本地固件（与 src-tauri/src/flash.rs 对应） ——

export type FlashMode = "fast" | "safe";
export interface FlashPart {
  name: string;
  offset: number;
  path: string;
  size: number;
}
export interface FlashPlan {
  parts: FlashPart[];
  port: string | null;
  esptool: string | null;
  /** 当前平台对应的 esptool 资产文件名，如 esptool-v5.7.0-windows-amd64.zip */
  esptoolAsset: string;
  /** 非空时不能开始刷写 */
  problems: string[];
}
export interface FlashProgress {
  percent: number;
  line: string;
}
export interface EsptoolDlProgress {
  done: number;
  total: number;
  source: string;
}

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
