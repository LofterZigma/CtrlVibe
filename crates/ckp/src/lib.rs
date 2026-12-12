//! CtrlVibe Keyboard Protocol (CKP) v1
//!
//! 键盘和电脑之间按行传 JSON 报文，一行一条，UTF-8，以 `\n` 结尾。
//! 真实硬件上 USB 走 HID 厂商自定义报告、蓝牙走 GATT 特征值，两者都把同样的报文切片传输；
//! 模拟器用本机 TCP 端口代替这两条物理链路（见 docs/PROTOCOL.md）。
//!
//! 约定：键盘只上报输入事件和自身状态（电量、拨杆位置），屏幕和灯效的内容全部由电脑下发。

use serde::{Deserialize, Serialize};

pub const PROTO_VERSION: u32 = 1;
/// 模拟 USB 链路的端口。键盘插着线时在此端口等待电脑连接
pub const USB_PORT: u16 = 47811;
/// 模拟蓝牙链路的端口。键盘蓝牙开着时在此端口广播（等待连接）
pub const BLE_PORT: u16 = 47812;
/// 一条报文的最大长度。超过的报文双方都直接丢弃
pub const MAX_FRAME: usize = 64 * 1024;
pub mod frame;

pub const KEY_COUNT: usize = 9;
pub const SWITCH_POSITIONS: usize = 3;
pub const SCREEN_W: u32 = 240;
pub const SCREEN_H: u32 = 135;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum Link {
    Usb,
    Ble,
}

impl Link {
    pub fn port(self) -> u16 {
        match self {
            Link::Usb => USB_PORT,
            Link::Ble => BLE_PORT,
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Link::Usb => "USB",
            Link::Ble => "蓝牙",
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    /// 0–100
    pub level: u8,
    pub charging: bool,
}

/// 键盘 → 电脑
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DeviceMsg {
    /// 链路建立后键盘发的第一条
    Hello {
        proto: u32,
        device_id: String,
        model: String,
        fw: String,
        hw: String,
        link: Link,
        battery: Battery,
        switch_pos: u8,
        /// 键盘里存着的配置版本号，0 表示从没同步过
        config_rev: u32,
    },
    /// 九个可编程键，id 为 0–8（从左上到右下）
    Key { id: u8, down: bool },
    /// Record 语音键
    Record { down: bool },
    /// 旋钮转动，正数顺时针，一格为 1
    Knob { delta: i8 },
    /// 旋钮按下
    KnobPress { down: bool },
    /// 拨杆位置 0–2（上、中、下）
    Switch { pos: u8 },
    Battery { level: u8, charging: bool },
    /// 对电脑下发报文的应答
    Ack {
        seq: u32,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
    },
    Pong { seq: u32 },
}

/// 电脑 → 键盘
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "t", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum HostMsg {
    Hello { proto: u32, host: String },
    Screen { seq: u32, frame: ScreenFrame },
    Light { seq: u32, light: LightCmd },
    /// 同步：把配置写进键盘存储
    Config { seq: u32, rev: u32, profile: DeviceProfile },
    Ping { seq: u32 },
    /// 自定义标志：24×24 RGB565（小端）的 base64。id 是内容哈希，和 Screen 里的 iconId 对应
    Icon { seq: u32, id: u32, w: u8, h: u8, data: String },
    /// 宠物动画帧：电脑缩放到设备尺寸后，每帧 RGB565（小端）的 base64。
    /// slot 是全局帧号（0 起，按 9 行顺序排），frames 是这次一共要发几帧；
    /// total 为 1 的那一帧表示这批传输的第一帧，键盘收到后会清空旧帧。
    Pet { seq: u32, slot: u16, frames: u16, w: u8, h: u8, data: String },
    /// 打开/关闭键盘上的麦克风。打开后键盘持续上报音频块（命令码 0x0A，二进制，不走 JSON），
    /// 关闭后把缓冲里剩下的发完为止。键盘不回 ack。
    Mic { on: bool },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScreenFrame {
    pub top: ScreenTop,
    pub mid: ScreenMid,
    pub bottom: ScreenBottom,
    /// 背光 0–100
    pub brightness: u8,
    /// 屏幕固定文案的语言："zh" 或 "en"。旧版本不带这个字段，按中文处理
    #[serde(default)]
    pub lang: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScreenTop {
    pub link: Option<Link>,
    pub battery: u8,
    pub charging: bool,
    /// 电脑格式化好的时间，例如 "14:32"
    pub time: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScreenMid {
    pub tool: String,
    pub model: String,
    pub perm: String,
    /// 权限档位的颜色，#RRGGBB
    pub perm_color: String,
    /// 旋钮进入模型选择时为 true，屏幕把模型名高亮
    pub model_select: bool,
    /// 模式名左侧的标志：内置 / 不显示 / 自定义图片
    #[serde(default)]
    pub logo: Logo,
    /// 自定义图片的编号（内容哈希）；键盘用它判断手里的图是不是这一张，0 表示没有
    #[serde(default)]
    pub icon_id: u32,
    /// 自定义图片本身（RGB565 的 base64），只在驱动发给自己界面的那份里带，不发给键盘
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub icon: String,
}

/// 模式名左侧小标志的显示方式
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Logo {
    /// 按工具名画内置图标（Claude / Cursor / Codex / 圆点）
    #[default]
    Builtin,
    /// 不画标志，模式名靠左
    None,
    /// 用户上传的 24×24 图片
    Custom,
}

/// 自定义标志的边长（像素）与 RGB565 字节数
pub const ICON_SIDE: usize = 24;
pub const ICON_BYTES: usize = ICON_SIDE * ICON_SIDE * 2;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum RecState {
    #[default]
    Idle,
    Recording,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum TaskStatus {
    #[default]
    Idle,
    Processing,
    Done,
    Error,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ScreenBottom {
    pub rec: RecState,
    pub rec_secs: u32,
    pub status: TaskStatus,
    /// 处理状态说明或错误提示
    pub message: String,
    /// 额度进度条（最多两条）：标签 + 剩余百分比 0–100。标签为空表示不画。
    /// 旧固件不认这些字段，仍显示 message 里的文字
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bar_a: String,
    #[serde(default)]
    pub bar_a_pct: u8,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub bar_b: String,
    #[serde(default)]
    pub bar_b_pct: u8,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "camelCase")]
pub enum LightState {
    #[default]
    Idle,
    Processing,
    Done,
    Error,
    Recording,
    LowBattery,
}

impl LightState {
    pub const ALL: [LightState; 6] = [
        LightState::Idle,
        LightState::Processing,
        LightState::Done,
        LightState::Error,
        LightState::Recording,
        LightState::LowBattery,
    ];
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum LightEffect {
    #[default]
    Solid,
    Breath,
    Blink,
    Flow,
    Off,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct LightCmd {
    pub state: LightState,
    /// #RRGGBB
    pub color: String,
    pub effect: LightEffect,
    /// 0–100
    pub brightness: u8,
}

/// 写进键盘存储的配置摘要。按键动作由电脑执行，键盘只存标签、档位名和灯色，
/// 用于断开电脑时键盘自己能显示「未连接」并按档位亮灯。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeviceProfile {
    pub active_mode: String,
    pub modes: Vec<ProfileMode>,
    pub light_brightness: u8,
    pub screen_brightness: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMode {
    pub name: String,
    pub key_labels: Vec<String>,
    pub switch_names: Vec<String>,
    pub switch_colors: Vec<String>,
}

/// 编码成一行（带结尾换行）
pub fn encode<T: Serialize>(msg: &T) -> String {
    let mut s = serde_json::to_string(msg).expect("CKP 报文总能序列化");
    s.push('\n');
    s
}

pub fn decode_device(line: &str) -> Result<DeviceMsg, serde_json::Error> {
    serde_json::from_str(line.trim_end())
}

pub fn decode_host(line: &str) -> Result<HostMsg, serde_json::Error> {
    serde_json::from_str(line.trim_end())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_event_wire_format() {
        let line = encode(&DeviceMsg::Key { id: 3, down: true });
        assert_eq!(line, "{\"t\":\"key\",\"id\":3,\"down\":true}\n");
        assert_eq!(decode_device(&line).unwrap(), DeviceMsg::Key { id: 3, down: true });
    }

    #[test]
    fn hello_round_trip() {
        let msg = DeviceMsg::Hello {
            proto: PROTO_VERSION,
            device_id: "CV-K9-0001".into(),
            model: "CtrlVibe K9".into(),
            fw: "1.0.0".into(),
            hw: "rev.B".into(),
            link: Link::Ble,
            battery: Battery { level: 80, charging: false },
            switch_pos: 1,
            config_rev: 0,
        };
        let line = encode(&msg);
        assert!(line.contains("\"deviceId\":\"CV-K9-0001\""));
        assert!(line.contains("\"link\":\"ble\""));
        assert_eq!(decode_device(&line).unwrap(), msg);
    }

    #[test]
    fn screen_round_trip() {
        let msg = HostMsg::Screen { seq: 7, frame: ScreenFrame::default() };
        assert_eq!(decode_host(&encode(&msg)).unwrap(), msg);
        let light = HostMsg::Light {
            seq: 1,
            light: LightCmd { state: LightState::LowBattery, color: "#ff0000".into(), effect: LightEffect::Blink, brightness: 50 },
        };
        let line = encode(&light);
        assert!(line.contains("\"state\":\"lowBattery\""));
        assert_eq!(decode_host(&line).unwrap(), light);
    }
}
