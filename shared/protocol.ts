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
  mid: {
    tool: string;
    model: string;
    perm: string;
    permColor: string;
    modelSelect: boolean;
    /** 模式名左侧的标志：builtin 按工具名画内置图标，none 不画，custom 用上传的图片 */
    logo?: Logo;
    /** 自定义图片的编号（内容哈希） */
    iconId?: number;
    /** 自定义图片：24×24 RGB565 小端字节的 base64。只给界面和模拟器用 */
    icon?: string;
  };
  bottom: {
    rec: RecState;
    recSecs: number;
    status: TaskStatus;
    message: string;
    /** 额度进度条（最多两条）：标签为空或缺省表示不画；百分比是剩余量 0–100 */
    barA?: string;
    barAPct?: number;
    barB?: string;
    barBPct?: number;
  };
  brightness: number;
  /** 屏幕固定文案的语言，缺省按中文 */
  lang?: "zh" | "en";
}

export type Logo = "builtin" | "none" | "custom";
/** 自定义图标的边长（像素） */
export const ICON_SIDE = 24;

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
