// CKP v1 的 TypeScript 镜像，字段与 crates/ckp/src/lib.rs 一一对应

export type Link = "usb" | "ble";

export interface Battery {
  level: number;
  charging: boolean;
}

export type RecState = "idle" | "recording";
export type TaskStatus = "idle" | "processing" | "done" | "error";
export type LightState = "idle" | "processing" | "done" | "error" | "recording" | "lowBattery";
export type LightEffect = "solid" | "breath" | "blink" | "flow" | "off";

export interface ScreenFrame {
  top: { link: Link | null; battery: number; charging: boolean; time: string };
  mid: { tool: string; model: string; perm: string; permColor: string; modelSelect: boolean };
  bottom: { rec: RecState; recSecs: number; status: TaskStatus; message: string };
  brightness: number;
}

export interface LightCmd {
  state: LightState;
  color: string;
  effect: LightEffect;
  brightness: number;
}

export interface ProfileMode {
  name: string;
  keyLabels: string[];
  switchNames: string[];
  switchColors: string[];
}

export interface DeviceProfile {
  activeMode: string;
  modes: ProfileMode[];
  lightBrightness: number;
  screenBrightness: number;
}

/** 键盘能产生的输入事件 */
export type InputEvent =
  | { t: "key"; id: number; down: boolean }
  | { t: "record"; down: boolean }
  | { t: "knob"; delta: number }
  | { t: "knobPress"; down: boolean }
  | { t: "switch"; pos: number };

export const LIGHT_STATE_LABEL: Record<LightState, string> = {
  idle: "空闲",
  processing: "处理中",
  done: "完成",
  error: "错误",
  recording: "录音中",
  lowBattery: "低电",
};

export const LIGHT_EFFECT_LABEL: Record<LightEffect, string> = {
  solid: "常亮",
  breath: "呼吸",
  blink: "闪烁",
  flow: "流水",
  off: "熄灭",
};
