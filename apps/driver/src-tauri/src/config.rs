//! 配置模型。
//!
//! 分两类：
//! - [`Config`]：键盘配置（九个键、旋钮、拨杆、灯条、屏幕、模式）。改动先存本地草稿，点「同步」才生效并写进键盘。
//! - [`Settings`]：软件设置（语音来源、云整理、开机自启）。只影响电脑这边，改了立即生效。

use serde::{Deserialize, Serialize};

pub const CONFIG_VERSION: u32 = 4;
/// 可编程键数量（9 键帽中一个是 Record）
pub const KEY_COUNT: usize = 8;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Mod {
    Ctrl,
    Shift,
    Alt,
    /// Windows 键 / ⌘
    Meta,
    /// 跨平台主修饰键：Windows 上是 Ctrl，macOS 上是 ⌘
    Mod,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum MacroStep {
    Key {
        #[serde(default)]
        mods: Vec<Mod>,
        key: String,
    },
    /// 用粘贴的方式输入一段文字（中文输入法组词时逐字打会乱序）
    Text { text: String },
    Delay { ms: u32 },
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Action {
    #[default]
    None,
    /// 单键
    Key { key: String },
    /// 组合键
    Combo { mods: Vec<Mod>, key: String },
    /// 宏：按顺序执行的一串按键、文字和等待
    Macro { steps: Vec<MacroStep> },
    /// 启动应用
    LaunchApp {
        path: String,
        #[serde(default)]
        args: Vec<String>,
    },
    /// 打开网址
    OpenUrl { url: String },
}

impl Action {
    /// 给界面和状态栏看的短文字
    pub fn describe(&self) -> String {
        match self {
            Action::None => "—".into(),
            Action::Key { key } => key.to_uppercase(),
            Action::Combo { mods, key } => {
                let mut parts: Vec<String> = mods
                    .iter()
                    .map(|m| match m {
                        Mod::Ctrl => "Ctrl",
                        Mod::Shift => "Shift",
                        Mod::Alt => "Alt",
                        Mod::Meta => "Win/⌘",
                        Mod::Mod => "Ctrl/⌘",
                    })
                    .map(String::from)
                    .collect();
                parts.push(key.to_uppercase());
                parts.join("+")
            }
            _ => "…".into(),
        }
    }
    pub fn key(key: &str) -> Self {
        Action::Key { key: key.into() }
    }
    pub fn combo(mods: &[Mod], key: &str) -> Self {
        Action::Combo { mods: mods.to_vec(), key: key.into() }
    }
    pub fn command(text: &str) -> Self {
        Action::Macro {
            steps: vec![
                MacroStep::Text { text: text.into() },
                MacroStep::Delay { ms: 60 },
                MacroStep::Key { mods: vec![], key: "enter".into() },
            ],
        }
    }
    pub fn url(url: &str) -> Self {
        Action::OpenUrl { url: url.into() }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KeyBinding {
    pub label: String,
    pub action: Action,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelEntry {
    pub name: String,
    /// 切到这个模型时执行的动作（例如在 Claude Code 里输入 /model opus）
    #[serde(default)]
    pub action: Action,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SwitchPosition {
    /// 档位含义，例如「只读」「询问」「自动」
    pub name: String,
    /// 灯条在空闲时的颜色
    pub color: String,
    /// 拨到这一档时依次执行
    #[serde(default)]
    pub actions: Vec<Action>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum VoiceRoute {
    /// 写到当前光标处
    #[default]
    Paste,
    /// 写到光标处后按回车发送
    PasteEnter,
    /// 只放进剪贴板
    Clipboard,
}

/// 组合键：同时按下 keys 里的所有键（0 起编号，对应 K1..K8）时执行 action，不再触发各键自己的动作
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Chord {
    pub keys: Vec<u8>,
    #[serde(default)]
    pub label: String,
    /// 凑齐时执行的动作；为空（none）时只作为「层」使用
    #[serde(default)]
    pub action: Action,
    /// 按住这组键期间，下列键改为执行对应动作（例如 K4+K7 按住，再按 K8 = Ctrl+C）
    #[serde(default)]
    pub then: Vec<ChordThen>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChordThen {
    pub key: u8,
    #[serde(default)]
    pub action: Action,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Mode {
    pub id: String,
    pub name: String,
    pub keys: Vec<KeyBinding>,
    pub models: Vec<ModelEntry>,
    pub switch: Vec<SwitchPosition>,
    /// 语音键的走向
    #[serde(default)]
    pub voice_route: VoiceRoute,
    /// 切换到这个模式时执行（可选）
    #[serde(default)]
    pub on_activate: Action,
    /// 组合键（同时按下多个键）
    #[serde(default)]
    pub chords: Vec<Chord>,
    /// 小屏幕上模式名左侧的标志：内置 / 不显示 / 自定义图片
    #[serde(default)]
    pub logo: ckp::Logo,
    /// 自定义图片：24×24 RGB565 小端字节的 base64，空表示没有
    #[serde(default)]
    pub icon: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum KnobRotate {
    /// 默认：转动切换 AI 工具，进入工具后切换模型
    #[default]
    AiTool,
    Custom,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KnobConfig {
    pub rotate: KnobRotate,
    /// rotate 为 custom 时使用
    #[serde(default)]
    pub cw: Action,
    #[serde(default)]
    pub ccw: Action,
    #[serde(default)]
    pub press: Action,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LightStyle {
    pub color: String,
    pub effect: ckp::LightEffect,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LightsConfig {
    pub brightness: u8,
    /// 空闲时用当前拨杆档位的颜色
    pub idle_uses_switch_color: bool,
    /// 电量低于等于这个值（且没在充电）时进入低电状态
    pub low_battery_at: u8,
    /// 空闲多少分钟后熄灭灯条；0 表示不熄灭。有操作或状态变化时恢复
    #[serde(default)]
    pub auto_off_min: u32,
    pub idle: LightStyle,
    pub processing: LightStyle,
    pub done: LightStyle,
    pub error: LightStyle,
    pub recording: LightStyle,
    pub low_battery: LightStyle,
}

impl LightsConfig {
    pub fn style(&self, state: ckp::LightState) -> &LightStyle {
        use ckp::LightState::*;
        match state {
            Idle => &self.idle,
            Processing => &self.processing,
            Done => &self.done,
            Error => &self.error,
            Recording => &self.recording,
            LowBattery => &self.low_battery,
        }
    }
}

/// 屏幕最下面一行空闲时显示什么（录音、处理中、出错等状态始终优先）
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum BottomLine {
    /// 原来的「Record 待命」
    #[default]
    Record,
    /// Codex 剩余额度（5 小时 / 每周）
    CodexQuota,
    /// Codex 今日 token 用量
    CodexUsage,
    /// Claude Code 今日 token 用量
    ClaudeUsage,
    /// 自定义文字，可带占位符
    Custom,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ScreenConfig {
    pub brightness: u8,
    pub clock24h: bool,
    #[serde(default)]
    pub bottom: BottomLine,
    /// bottom 为 Custom 时的文字
    #[serde(default)]
    pub bottom_text: String,
    /// 键盘右下角用哪只自定义宠物（pets/<id>）；空表示不用自定义宠物
    #[serde(default)]
    pub pet_id: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub version: u32,
    pub modes: Vec<Mode>,
    pub knob: KnobConfig,
    pub lights: LightsConfig,
    pub screen: ScreenConfig,
}

// ———————————————————————— 预设 ————————————————————————

fn kb(label: &str, action: Action) -> KeyBinding {
    KeyBinding { label: label.into(), action }
}

fn model(name: &str, action: Action) -> ModelEntry {
    ModelEntry { name: name.into(), action }
}

fn pos(name: &str, color: &str, actions: Vec<Action>) -> SwitchPosition {
    SwitchPosition { name: name.into(), color: color.into(), actions }
}

pub const COLOR_SAFE: &str = "#38bdf8";
pub const COLOR_ASK: &str = "#fbbf24";
pub const COLOR_AUTO: &str = "#f43f5e";

fn claude_code() -> Mode {
    Mode {
        id: "claude-code".into(),
        name: "Claude Code".into(),
        keys: vec![
            kb("允许", Action::key("1")),
            kb("总是允许", Action::key("2")),
            kb("拒绝", Action::key("esc")),
            kb("中断", Action::key("esc")),
            kb("清空上下文", Action::command("/clear")),
            kb("压缩上下文", Action::command("/compact")),
            kb("切换权限模式", Action::combo(&[Mod::Shift], "tab")),
            kb("回退", Action::Macro {
                steps: vec![
                    MacroStep::Key { mods: vec![], key: "esc".into() },
                    MacroStep::Delay { ms: 80 },
                    MacroStep::Key { mods: vec![], key: "esc".into() },
                ],
            }),
                    ],
        models: vec![
            model("Opus", Action::command("/model opus")),
            model("Sonnet", Action::command("/model sonnet")),
            model("Haiku", Action::command("/model haiku")),
        ],
        switch: vec![
            pos("只读", COLOR_SAFE, vec![]),
            pos("询问", COLOR_ASK, vec![]),
            pos("自动", COLOR_AUTO, vec![]),
        ],
        voice_route: VoiceRoute::Paste,
        on_activate: Action::None,
        chords: vec![],
        logo: Default::default(),
        icon: String::new(),
    }
}

fn cursor() -> Mode {
    Mode {
        id: "cursor".into(),
        name: "Cursor".into(),
        keys: vec![
            kb("接受", Action::combo(&[Mod::Mod], "enter")),
            kb("拒绝", Action::combo(&[Mod::Mod], "backspace")),
            kb("停止", Action::combo(&[Mod::Mod, Mod::Shift], "backspace")),
            kb("对话", Action::combo(&[Mod::Mod], "l")),
            kb("Agent", Action::combo(&[Mod::Mod], "i")),
            kb("行内编辑", Action::combo(&[Mod::Mod], "k")),
            kb("命令面板", Action::combo(&[Mod::Mod, Mod::Shift], "p")),
            kb("终端", Action::combo(&[Mod::Ctrl], "`")),
                    ],
        models: vec![
            model("Auto", Action::None),
            model("Claude Sonnet", Action::None),
            model("GPT-5", Action::None),
        ],
        switch: vec![
            pos("只读", COLOR_SAFE, vec![]),
            pos("询问", COLOR_ASK, vec![]),
            pos("自动", COLOR_AUTO, vec![]),
        ],
        voice_route: VoiceRoute::Paste,
        on_activate: Action::None,
        chords: vec![],
        logo: Default::default(),
        icon: String::new(),
    }
}

fn codex() -> Mode {
    Mode {
        id: "codex".into(),
        name: "Codex".into(),
        keys: vec![
            kb("允许", Action::key("y")),
            kb("本会话允许", Action::key("a")),
            kb("拒绝", Action::key("n")),
            kb("中断", Action::key("esc")),
            kb("新会话", Action::command("/new")),
            kb("压缩", Action::command("/compact")),
            kb("审批设置", Action::command("/approvals")),
            kb("查看改动", Action::command("/diff")),
                    ],
        models: vec![
            model("gpt-5-codex", Action::None),
            model("gpt-5", Action::None),
        ],
        switch: vec![
            pos("只读", COLOR_SAFE, vec![]),
            pos("询问", COLOR_ASK, vec![]),
            pos("自动", COLOR_AUTO, vec![]),
        ],
        voice_route: VoiceRoute::PasteEnter,
        on_activate: Action::None,
        chords: vec![],
        logo: Default::default(),
        icon: String::new(),
    }
}

fn style(color: &str, effect: ckp::LightEffect) -> LightStyle {
    LightStyle { color: color.into(), effect }
}

/// 灯珠是 WS2812（每通道 8 位，共 24 位色），键盘固件只认 `#rrggbb`。
/// 这里把颜色统一成小写 `#rrggbb`：`#rgb` 展开，其他写法（含空串）换成默认色，
/// 避免固件把解析失败的颜色当成黑色、预览又当成白色。
fn clean_color(s: &str, fallback: &str) -> String {
    let h = s.trim().trim_start_matches('#');
    if h.is_empty() || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return fallback.into();
    }
    match h.len() {
        6 => format!("#{}", h.to_ascii_lowercase()),
        3 => {
            let mut out = String::from("#");
            for c in h.chars() {
                out.push(c.to_ascii_lowercase());
                out.push(c.to_ascii_lowercase());
            }
            out
        }
        _ => fallback.into(),
    }
}

impl Default for LightsConfig {
    fn default() -> Self {
        use ckp::LightEffect::*;
        LightsConfig {
            brightness: 70,
            idle_uses_switch_color: true,
            low_battery_at: 15,
            auto_off_min: 0,
            idle: style("#94a3b8", Solid),
            processing: style("#a855f7", Flow),
            done: style("#22c55e", Solid),
            error: style("#ef4444", Blink),
            recording: style("#ef4444", Breath),
            low_battery: style("#f97316", Blink),
        }
    }
}

impl Default for Config {
    fn default() -> Self {
        Config {
            version: CONFIG_VERSION,
            modes: vec![claude_code(), cursor(), codex()],
            knob: KnobConfig::default(),
            lights: LightsConfig::default(),
            screen: ScreenConfig { brightness: 80, clock24h: true, bottom: BottomLine::Record, bottom_text: String::new(), pet_id: String::new() },
        }
    }
}

/// 自定义图标的原始字节（24×24 RGB565）；不是合法 base64 或长度不对就返回 None
pub fn icon_bytes(b64: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    if b64.is_empty() {
        return None;
    }
    let raw = base64::engine::general_purpose::STANDARD.decode(b64).ok()?;
    (raw.len() == ckp::ICON_BYTES).then_some(raw)
}

/// 图标内容的 32 位哈希（FNV-1a），当作编号。永远不为 0
pub fn icon_id(raw: &[u8]) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in raw {
        h ^= *b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h.max(1)
}
impl Config {
    /// 读进来的配置可能缺项或越界，统一修整成能用的样子
    pub fn normalize(&mut self) {
        self.version = CONFIG_VERSION;
        if self.modes.is_empty() {
            self.modes = Config::default().modes;
        }
        let mut seen = std::collections::HashSet::new();
        for (i, m) in self.modes.iter_mut().enumerate() {
            if m.id.trim().is_empty() || !seen.insert(m.id.clone()) {
                m.id = format!("mode-{}", i + 1);
                seen.insert(m.id.clone());
            }
            m.keys.resize_with(KEY_COUNT, KeyBinding::default);
            m.keys.truncate(KEY_COUNT);
            // 组合键：键位排序去重，丢弃越界或不足两个键的，同一组键只留第一条
            let mut seen_chords: Vec<Vec<u8>> = Vec::new();
            m.chords.retain_mut(|c| {
                c.keys.sort_unstable();
                c.keys.dedup();
                c.keys.retain(|k| (*k as usize) < KEY_COUNT);
                let ck = c.keys.clone();
                let mut tk = std::collections::HashSet::new();
                c.then.retain(|t| (t.key as usize) < KEY_COUNT && !ck.contains(&t.key) && tk.insert(t.key));
                // 只丢弃重复组合；不足两键的保留（用户可能还在编辑），引擎会跳过它们
                if seen_chords.contains(&c.keys) {
                    return false;
                }
                if c.keys.len() >= 2 {
                    seen_chords.push(c.keys.clone());
                }
                true
            });
            let defaults = [COLOR_SAFE, COLOR_ASK, COLOR_AUTO];
            while m.switch.len() < ckp::SWITCH_POSITIONS {
                let n = m.switch.len();
                m.switch.push(pos(&format!("档 {}", n + 1), defaults[n], vec![]));
            }
            m.switch.truncate(ckp::SWITCH_POSITIONS);
            for (p, d) in m.switch.iter_mut().zip(defaults) {
                p.color = clean_color(&p.color, d);
            }
            if icon_bytes(&m.icon).is_none() {
                m.icon.clear();
            }
            if m.logo == ckp::Logo::Custom && m.icon.is_empty() {
                m.logo = ckp::Logo::Builtin;
            }
            if m.models.is_empty() {
                m.models.push(model("默认", Action::None));
            }
        }
        let d = LightsConfig::default();
        let l = &mut self.lights;
        l.idle.color = clean_color(&l.idle.color, &d.idle.color);
        l.processing.color = clean_color(&l.processing.color, &d.processing.color);
        l.done.color = clean_color(&l.done.color, &d.done.color);
        l.error.color = clean_color(&l.error.color, &d.error.color);
        l.recording.color = clean_color(&l.recording.color, &d.recording.color);
        l.low_battery.color = clean_color(&l.low_battery.color, &d.low_battery.color);
        self.lights.brightness = self.lights.brightness.min(100);
        self.lights.low_battery_at = self.lights.low_battery_at.min(100);
        self.lights.auto_off_min = self.lights.auto_off_min.min(24 * 60);
        self.screen.brightness = self.screen.brightness.clamp(5, 100);
    }

    pub fn mode(&self, id: &str) -> Option<&Mode> {
        self.modes.iter().find(|m| m.id == id)
    }

    /// 写进键盘的配置摘要
    pub fn device_profile(&self, active_mode: &str) -> ckp::DeviceProfile {
        ckp::DeviceProfile {
            active_mode: self.mode(active_mode).map(|m| m.name.clone()).unwrap_or_default(),
            modes: self
                .modes
                .iter()
                .map(|m| ckp::ProfileMode {
                    name: m.name.clone(),
                    key_labels: m.keys.iter().map(|k| k.label.clone()).collect(),
                    switch_names: m.switch.iter().map(|s| s.name.clone()).collect(),
                    switch_colors: m.switch.iter().map(|s| s.color.clone()).collect(),
                })
                .collect(),
            light_brightness: self.lights.brightness,
            screen_brightness: self.screen.brightness,
        }
    }

    /// 和另一份配置相比有几处改动。一个按键、一个拨杆档位、一种灯效各算一处
    pub fn diff_count(&self, other: &Config) -> usize {
        let mut n = 0;
        for m in &self.modes {
            match other.mode(&m.id) {
                None => n += 1,
                Some(o) => {
                    n += (m.name != o.name) as usize;
                    n += m.keys.iter().zip(&o.keys).filter(|(a, b)| a != b).count();
                    n += m.keys.len().abs_diff(o.keys.len());
                    n += (m.models != o.models) as usize;
                    n += m.switch.iter().zip(&o.switch).filter(|(a, b)| a != b).count();
                    n += (m.voice_route != o.voice_route) as usize;
                    n += (m.on_activate != o.on_activate) as usize;
                    n += (m.chords != o.chords) as usize;
                    n += (m.logo != o.logo || m.icon != o.icon) as usize;
                }
            }
        }
        n += other.modes.iter().filter(|o| self.mode(&o.id).is_none()).count();
        let order_self: Vec<_> = self.modes.iter().map(|m| &m.id).collect();
        let order_other: Vec<_> = other.modes.iter().map(|m| &m.id).collect();
        if order_self.len() == order_other.len() && order_self != order_other {
            n += 1;
        }
        n += (self.knob != other.knob) as usize;
        for s in ckp::LightState::ALL {
            n += (self.lights.style(s) != other.lights.style(s)) as usize;
        }
        n += (self.lights.brightness != other.lights.brightness) as usize;
        n += (self.lights.idle_uses_switch_color != other.lights.idle_uses_switch_color) as usize;
        n += (self.lights.low_battery_at != other.lights.low_battery_at) as usize;
        n += (self.lights.auto_off_min != other.lights.auto_off_min) as usize;
        n += (self.screen != other.screen) as usize;
        n
    }

    /// 所有会启动程序或打开网址的动作，导入时给用户过目
    pub fn external_actions(&self) -> Vec<String> {
        let mut out = Vec::new();
        let mut visit = |where_: String, a: &Action| match a {
            Action::LaunchApp { path, args } => {
                out.push(format!("{where_}：启动 {path} {}", args.join(" ")).trim_end().to_string())
            }
            Action::OpenUrl { url } => out.push(format!("{where_}：打开 {url}")),
            _ => {}
        };
        for m in &self.modes {
            for (i, k) in m.keys.iter().enumerate() {
                visit(format!("{} · K{}", m.name, i + 1), &k.action);
            }
            for md in &m.models {
                visit(format!("{} · 模型 {}", m.name, md.name), &md.action);
            }
            for (i, p) in m.switch.iter().enumerate() {
                for a in &p.actions {
                    visit(format!("{} · 拨杆 {}", m.name, i + 1), a);
                }
            }
            visit(format!("{} · 切换时", m.name), &m.on_activate);
        }
        visit("旋钮 顺时针".into(), &self.knob.cw);
        visit("旋钮 逆时针".into(), &self.knob.ccw);
        visit("旋钮 按下".into(), &self.knob.press);
        out
    }
}

// ———————————————————————— 软件设置 ————————————————————————

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum VoiceSource {
    /// 免费输入法（微信输入法、豆包输入法）：用户先用输入法说出文字，选中后按快捷键整理替换
    Ime,
    /// 内部语音转化（基于 SpeakMore）：本软件录音并转写
    #[default]
    Internal,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ImeApp {
    #[default]
    Wechat,
    Doubao,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum VoiceMethod {
    /// 录音直接发给能收音频的模型，一步出成品
    #[default]
    Native,
    /// 先转成文字，再交给文字模型整理
    Hybrid,
    /// 本机模型离线转写，不上传
    Offline,
    /// 苹果自带的语音识别（仅 macOS，强制本机识别）
    Apple,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum NativeProvider {
    #[default]
    Gemini,
    /// OpenAI 兼容接口里能收音频的模型（OpenAI gpt-4o-audio、通义千问 Omni 等）
    OpenaiAudio,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NativeSettings {
    pub provider: NativeProvider,
    pub base_url: String,
    pub model: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AsrSettings {
    /// OpenAI 兼容的 /audio/transcriptions 接口
    pub base_url: String,
    pub model: String,
    pub language: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OfflineSettings {
    /// whisper.cpp 的命令行程序（whisper-cli）
    pub exe_path: String,
    /// ggml 模型文件
    pub model_path: String,
    pub language: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImeSettings {
    pub app: ImeApp,
    /// 按 Record 键时替用户按下的快捷键（输入法自己的语音输入键）
    #[serde(default)]
    pub action: Action,
    /// false：按一次 Record 执行一次；true：按一次开始模拟按住，下一次按 Record 才松开
    #[serde(default)]
    pub hold: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceSettings {
    pub source: VoiceSource,
    pub ime: ImeSettings,
    pub method: VoiceMethod,
    pub native: NativeSettings,
    pub asr: AsrSettings,
    pub offline: OfflineSettings,
    /// 按住超过这么久再松开算「按住说话」，否则算「按一下开始、再按一下结束」
    pub hold_ms: u32,
    pub max_secs: u32,
    /// 语音写到光标处后是否自动按回车发送（仅对「写到光标处并回车发送」的模式有效）
    #[serde(default = "default_true")]
    pub auto_send: bool,
}

fn default_true() -> bool {
    true
}

/// 云整理：把转写原文交给文字模型去掉语气词、处理改口、分条、补标点
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PolishSettings {
    pub enabled: bool,
    pub vendor: String,
    pub base_url: String,
    pub model: String,
    /// 账号（密钥）最近一次验证通过的时间
    #[serde(default)]
    pub verified_at: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Language {
    #[default]
    Zh,
    En,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    Light,
    Dark,
    System,
}

/// 界面偏好
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct UiSettings {
    pub language: Language,
    pub theme: Theme,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub onboarded: bool,
    pub autostart: bool,
    pub voice: VoiceSettings,
    pub polish: PolishSettings,
    #[serde(default)]
    pub ui: UiSettings,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            onboarded: false,
            autostart: false,
            voice: VoiceSettings {
                source: VoiceSource::Internal,
                ime: ImeSettings { app: ImeApp::Wechat, action: Action::None, hold: false },
                method: VoiceMethod::Hybrid,
                native: NativeSettings {
                    provider: NativeProvider::Gemini,
                    base_url: "https://generativelanguage.googleapis.com".into(),
                    model: "gemini-2.5-flash".into(),
                },
                asr: AsrSettings {
                    base_url: "https://open.bigmodel.cn/api/paas/v4".into(),
                    model: "glm-asr".into(),
                    language: "zh".into(),
                },
                offline: OfflineSettings { language: "zh".into(), ..Default::default() },
                hold_ms: 400,
                max_secs: 180,
                auto_send: true,
            },
            polish: PolishSettings {
                enabled: true,
                vendor: "DeepSeek".into(),
                base_url: "https://api.deepseek.com".into(),
                model: "deepseek-chat".into(),
                verified_at: None,
            },
            ui: UiSettings::default(),
        }
    }
}

impl Settings {
    pub fn normalize(&mut self) {
        self.voice.hold_ms = self.voice.hold_ms.clamp(150, 2000);
        self.voice.max_secs = self.voice.max_secs.clamp(10, 600);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_are_normal() {
        let c = Config::default();
        let mut n = c.clone();
        n.normalize();
        assert_eq!(c, n);
        for m in &c.modes {
            assert_eq!(m.keys.len(), 8);
            assert_eq!(m.switch.len(), 3);
        }
    }

    #[test]
    fn diff_counts_each_item() {
        let a = Config::default();
        let mut b = a.clone();
        assert_eq!(a.diff_count(&b), 0);
        b.modes[0].keys[2].label = "改了".into();
        b.modes[1].switch[0].color = "#000000".into();
        b.lights.error.color = "#ffffff".into();
        assert_eq!(b.diff_count(&a), 3);
        b.modes.push(Mode { id: "new".into(), ..a.modes[0].clone() });
        assert_eq!(b.diff_count(&a), 4);
    }

    #[test]
    fn icon_bytes_and_id() {
        use base64::Engine;
        let raw = vec![0x12u8; ckp::ICON_BYTES];
        let b64 = base64::engine::general_purpose::STANDARD.encode(&raw);
        assert_eq!(icon_bytes(&b64), Some(raw.clone()));
        assert_eq!(icon_bytes(""), None);
        assert_eq!(icon_bytes("不是base64"), None);
        let short = base64::engine::general_purpose::STANDARD.encode([0u8; 10]);
        assert_eq!(icon_bytes(&short), None);
        let mut other = raw.clone();
        other[100] ^= 1;
        assert_ne!(icon_id(&raw), icon_id(&other));
        assert_eq!(icon_id(&raw), icon_id(&raw));
        assert_ne!(icon_id(&[]), 0);
    }

    #[test]
    fn logo_and_icon_are_counted_and_repaired() {
        use base64::Engine;
        let a = Config::default();
        let mut b = a.clone();
        b.modes[0].logo = ckp::Logo::None;
        assert_eq!(b.diff_count(&a), 1);
        b.modes[1].icon = base64::engine::general_purpose::STANDARD.encode(vec![0u8; ckp::ICON_BYTES]);
        assert_eq!(b.diff_count(&a), 2);
        // 自定义但没图 → 退回内置；图不合法 → 清掉
        let mut c = a.clone();
        c.modes[0].logo = ckp::Logo::Custom;
        c.modes[1].icon = "xxxx".into();
        c.normalize();
        assert_eq!(c.modes[0].logo, ckp::Logo::Builtin);
        assert!(c.modes[1].icon.is_empty());
    }

    #[test]
    fn old_config_without_logo_fields_loads() {
        let mut v = serde_json::to_value(Config::default()).unwrap();
        for m in v["modes"].as_array_mut().unwrap() {
            m.as_object_mut().unwrap().remove("logo");
            m.as_object_mut().unwrap().remove("icon");
        }
        let c: Config = serde_json::from_value(v).unwrap();
        assert!(c.modes.iter().all(|m| m.logo == ckp::Logo::Builtin && m.icon.is_empty()));
    }

    #[test]
    fn colors_are_normalized_to_rrggbb() {
        assert_eq!(clean_color("#AbCdEf", "#000000"), "#abcdef");
        assert_eq!(clean_color(" #f0a ", "#000000"), "#ff00aa");
        assert_eq!(clean_color("12ab34", "#000000"), "#12ab34");
        for bad in ["", "#", "red", "#12345", "#1234567", "#gg0000"] {
            assert_eq!(clean_color(bad, "#38bdf8"), "#38bdf8", "{bad:?}");
        }
        let mut c = Config::default();
        c.modes[0].switch[1].color = "#FBBF24".into();
        c.modes[0].switch[2].color = "oops".into();
        c.lights.error.color = "#F00".into();
        c.normalize();
        assert_eq!(c.modes[0].switch[1].color, "#fbbf24");
        assert_eq!(c.modes[0].switch[2].color, COLOR_AUTO);
        assert_eq!(c.lights.error.color, "#ff0000");
    }

    #[test]
    fn action_json_shape() {
        let a = Action::combo(&[Mod::Mod, Mod::Shift], "p");
        let j = serde_json::to_string(&a).unwrap();
        assert_eq!(j, r#"{"type":"combo","mods":["mod","shift"],"key":"p"}"#);
        let back: Action = serde_json::from_str(&j).unwrap();
        assert_eq!(a, back);
    }
}
