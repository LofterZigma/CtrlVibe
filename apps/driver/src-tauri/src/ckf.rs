//! .ckf 配置文件的导入导出。
//!
//! 当前版本（v4）是 JSON：`{"format":"ctrlvibe-ckf","version":4,"config":{…},"voice":{…},"polish":{…}}`。
//! 文件里不含任何密钥。
//!
//! 旧版 .ckf 的格式没有随需求文档提供，这里按两种最可能的样子做了兼容（见 docs/CKF.md）：
//! - v3：JSON，`profiles[]`，每个按键写成 `{label,type,value}`；
//! - v1/v2：INI 文本，`[profile.名称]` 下 `key1=类型:值|标签`。
//! 拿到真实的旧文件后应以它为准调整 [`legacy_json`] 和 [`legacy_ini`]。

use crate::config::{Action, Config, MacroStep, Mod, ModelEntry, Mode, PolishSettings, SwitchPosition, VoiceSettings, COLOR_ASK, COLOR_AUTO, COLOR_SAFE};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use crate::i18n::tr;

pub const FORMAT: &str = "ctrlvibe-ckf";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CkfFile {
    format: String,
    version: u32,
    #[serde(default)]
    exported_at: String,
    #[serde(default)]
    app: String,
    config: Config,
    #[serde(default)]
    voice: Option<VoiceSettings>,
    #[serde(default)]
    polish: Option<PolishExport>,
}

/// 导出时只带云整理的服务地址和模型，不带账号状态和密钥
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PolishExport {
    enabled: bool,
    vendor: String,
    base_url: String,
    model: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    pub config: Config,
    pub voice: Option<VoiceSettings>,
    /// enabled, vendor, base_url, model
    pub polish: Option<(bool, String, String, String)>,
    pub source_version: u32,
    pub legacy: bool,
    pub notes: Vec<String>,
    pub external: Vec<String>,
}

pub fn export(config: &Config, voice: &VoiceSettings, polish: &PolishSettings) -> String {
    let file = CkfFile {
        format: FORMAT.into(),
        version: crate::config::CONFIG_VERSION,
        exported_at: chrono::Local::now().to_rfc3339(),
        app: format!("CtrlVibe {}", env!("CARGO_PKG_VERSION")),
        config: config.clone(),
        voice: Some(voice.clone()),
        polish: Some(PolishExport {
            enabled: polish.enabled,
            vendor: polish.vendor.clone(),
            base_url: polish.base_url.clone(),
            model: polish.model.clone(),
        }),
    };
    serde_json::to_string_pretty(&file).expect("配置总能序列化")
}

fn decode_text(bytes: &[u8]) -> String {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(bytes).into_owned()
}

pub fn import(bytes: &[u8]) -> Result<Imported> {
    if bytes.len() > 4 * 1024 * 1024 {
        tbail!("文件超过 4MB，不像是配置文件", "The file is over 4 MB and is not a config file");
    }
    let text = decode_text(bytes);
    let trimmed = text.trim_start();
    let mut out = if trimmed.starts_with('{') {
        let value: Value = serde_json::from_str(trimmed).context(tr("文件不是有效的 JSON", "The file is not valid JSON"))?;
        if value.get("format").and_then(Value::as_str) == Some(FORMAT) {
            current(value)?
        } else {
            legacy_json(&value)?
        }
    } else {
        legacy_ini(&text)?
    };
    out.config.normalize();
    out.external = out.config.external_actions();
    Ok(out)
}

fn current(value: Value) -> Result<Imported> {
    let version = value.get("version").and_then(Value::as_u64).unwrap_or(0) as u32;
    if version > crate::config::CONFIG_VERSION {
        tbail!("这是更新版本（v{version}）的配置文件，请先升级软件", "This config is from a newer version (v{version}); update CtrlVibe first");
    }
    let file: CkfFile = serde_json::from_value(value).context(tr("配置文件内容不完整", "The config file is incomplete"))?;
    let mut voice = file.voice;
    if let Some(v) = voice.as_mut() {
        v.hold_ms = v.hold_ms.clamp(150, 2000);
    }
    Ok(Imported {
        config: file.config,
        voice,
        polish: file.polish.map(|p| (p.enabled, p.vendor, p.base_url, p.model)),
        source_version: version,
        legacy: false,
        notes: vec![tr("文件里不含密钥，导入后如需云整理或语音模型，请重新填写密钥", "The file has no API keys; enter them again for cloud polish or voice models").into()],
        external: vec![],
    })
}

// ———————————————————————— 旧版 ————————————————————————

/// "ctrl+shift+p" → ([Ctrl, Shift], "p")
pub fn parse_combo(s: &str) -> Result<(Vec<Mod>, String)> {
    let parts: Vec<String> = s.split('+').map(|p| p.trim().to_lowercase()).filter(|p| !p.is_empty()).collect();
    let Some((key, mods)) = parts.split_last() else { tbail!("组合键是空的", "The shortcut is empty") };
    let mut out = Vec::new();
    for m in mods {
        out.push(match m.as_str() {
            "ctrl" | "control" => Mod::Ctrl,
            "shift" => Mod::Shift,
            "alt" | "option" | "opt" => Mod::Alt,
            "win" | "meta" | "cmd" | "command" | "super" => Mod::Meta,
            "mod" | "cmdorctrl" | "commandorcontrol" => Mod::Mod,
            other => tbail!("认不出修饰键「{other}」", "Unknown modifier \"{other}\""),
        });
    }
    Ok((out, normalize_key(key)))
}

fn normalize_key(k: &str) -> String {
    match k {
        "return" => "enter".into(),
        "escape" => "esc".into(),
        "del" => "delete".into(),
        "bksp" => "backspace".into(),
        other => other.into(),
    }
}

/// "ctrl+c; delay 100; text 你好; enter"
fn parse_macro(s: &str) -> Result<Vec<MacroStep>> {
    let mut steps = Vec::new();
    for raw in s.split([';', ',']) {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        let lower = item.to_lowercase();
        if let Some(rest) = lower.strip_prefix("delay").or_else(|| lower.strip_prefix("wait")) {
            let ms: u32 = rest.trim_start_matches([':', ' ']).trim().trim_end_matches("ms").parse().context(tr("宏里的等待时间不是数字", "A wait time in the macro is not a number"))?;
            steps.push(MacroStep::Delay { ms: ms.min(10_000) });
        } else if lower.starts_with("text") {
            let text = item[4..].trim_start_matches([':', ' ']).to_string();
            steps.push(MacroStep::Text { text });
        } else {
            let (mods, key) = parse_combo(item)?;
            steps.push(MacroStep::Key { mods, key });
        }
    }
    if steps.is_empty() {
        tbail!("宏是空的", "The macro is empty");
    }
    Ok(steps)
}

fn legacy_action(kind: &str, value: &str, args: &[String]) -> Result<Action> {
    let value = value.trim();
    Ok(match kind.trim().to_lowercase().as_str() {
        "" | "none" => Action::None,
        "key" => Action::Key { key: normalize_key(&value.to_lowercase()) },
        "combo" | "hotkey" | "shortcut" => {
            let (mods, key) = parse_combo(value)?;
            Action::Combo { mods, key }
        }
        "macro" => Action::Macro { steps: parse_macro(value)? },
        "text" => Action::Macro { steps: vec![MacroStep::Text { text: value.into() }] },
        "app" | "launch" | "run" => Action::LaunchApp { path: value.into(), args: args.to_vec() },
        "url" | "link" | "web" => Action::OpenUrl { url: value.into() },
        other => tbail!("认不出动作类型「{other}」", "Unknown action type \"{other}\""),
    })
}

fn blank_mode(name: &str, index: usize) -> Mode {
    let base = Config::default();
    let template = base.modes.iter().find(|m| m.name.eq_ignore_ascii_case(name));
    Mode {
        id: template.map(|m| m.id.clone()).unwrap_or_else(|| format!("legacy-{}", index + 1)),
        name: name.into(),
        keys: vec![Default::default(); crate::config::KEY_COUNT],
        models: template.map(|m| m.models.clone()).unwrap_or_default(),
        switch: vec![
            SwitchPosition { name: tr("只读", "Read-only").into(), color: COLOR_SAFE.into(), actions: vec![] },
            SwitchPosition { name: tr("询问", "Ask").into(), color: COLOR_ASK.into(), actions: vec![] },
            SwitchPosition { name: tr("自动", "Auto").into(), color: COLOR_AUTO.into(), actions: vec![] },
        ],
        voice_route: Default::default(),
        on_activate: Action::None,
        chords: vec![],
        logo: Default::default(),
        icon: String::new(),
    }
}

fn legacy_json(v: &Value) -> Result<Imported> {
    let version = v.get("version").and_then(Value::as_u64).unwrap_or(3) as u32;
    let profiles = v
        .get("profiles")
        .and_then(Value::as_array)
        .ok_or_else(|| tanyhow!("认不出这个 .ckf 文件：既不是 v4 格式，也没有旧版的 profiles 字段", "Unrecognized .ckf file: not v4 and no legacy profiles field"))?;
    let mut notes = vec![t!("从旧版 v{version} 配置转换而来", "Converted from a legacy v{version} config")];
    let mut config = Config { modes: vec![], ..Config::default() };
    for (pi, p) in profiles.iter().enumerate() {
        let name = p.get("name").and_then(Value::as_str).unwrap_or(tr("未命名模式", "Unnamed mode"));
        let mut mode = blank_mode(name, pi);
        if let Some(keys) = p.get("keys").and_then(Value::as_array) {
            for (ki, k) in keys.iter().enumerate().take(crate::config::KEY_COUNT) {
                let label = k.get("label").and_then(Value::as_str).unwrap_or("").to_string();
                let kind = k.get("type").and_then(Value::as_str).unwrap_or("none");
                let value = k.get("value").and_then(Value::as_str).unwrap_or("");
                let args: Vec<String> = k
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                    .unwrap_or_default();
                match legacy_action(kind, value, &args) {
                    Ok(action) => mode.keys[ki] = crate::config::KeyBinding { label, action },
                    Err(e) => notes.push(t!("{name} · K{}：{e}，已留空", "{name} · K{}: {e}; left empty", ki + 1)),
                }
            }
        }
        if let Some(models) = p.get("models").and_then(Value::as_array) {
            let list: Vec<ModelEntry> = models
                .iter()
                .filter_map(|m| m.as_str())
                .map(|n| ModelEntry { name: n.into(), action: Action::None })
                .collect();
            if !list.is_empty() {
                mode.models = list;
            }
        }
        if let Some(sw) = p.get("switch").and_then(Value::as_array) {
            for (si, s) in sw.iter().enumerate().take(ckp::SWITCH_POSITIONS) {
                if let Some(n) = s.get("name").and_then(Value::as_str) {
                    mode.switch[si].name = n.into();
                }
                if let Some(c) = s.get("color").and_then(Value::as_str) {
                    mode.switch[si].color = c.into();
                }
            }
        }
        config.modes.push(mode);
    }
    if let Some(b) = v.pointer("/lights/brightness").and_then(Value::as_u64) {
        config.lights.brightness = b.min(100) as u8;
    }
    if let Some(b) = v.pointer("/screen/brightness").and_then(Value::as_u64) {
        config.screen.brightness = b.min(100) as u8;
    }
    notes.push(tr("旧版没有的设置（灯效、旋钮、语音走向）使用默认值", "Settings missing from the legacy file (lights, knob, voice output) use defaults").into());
    Ok(Imported { config, voice: None, polish: None, source_version: version, legacy: true, notes, external: vec![] })
}

fn legacy_ini(text: &str) -> Result<Imported> {
    let mut version = 1;
    let mut notes = vec![];
    let mut config = Config { modes: vec![], ..Config::default() };
    let mut section = String::new();
    let mut saw_any = false;
    for (ln, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with(';') || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            section = line[1..line.len() - 1].trim().to_string();
            if let Some(name) = section.strip_prefix("profile.").or_else(|| section.strip_prefix("profile:")) {
                let idx = config.modes.len();
                config.modes.push(blank_mode(name.trim(), idx));
            }
            saw_any = true;
            continue;
        }
        let Some((k, v)) = line.split_once('=') else {
            notes.push(t!("第 {} 行看不懂，已跳过", "Skipped unreadable line {}", ln + 1));
            continue;
        };
        let (k, v) = (k.trim().to_lowercase(), v.trim());
        if section == "general" {
            match k.as_str() {
                "version" => version = v.parse().unwrap_or(1),
                "brightness" | "light_brightness" => config.lights.brightness = v.parse::<u8>().unwrap_or(70).min(100),
                "screen_brightness" => config.screen.brightness = v.parse::<u8>().unwrap_or(80).min(100),
                _ => {}
            }
            continue;
        }
        let Some(mode) = config.modes.last_mut() else { continue };
        let mname = mode.name.clone();
        if let Some(n) = k.strip_prefix("key").and_then(|n| n.parse::<usize>().ok()) {
            if !(1..=crate::config::KEY_COUNT).contains(&n) {
                continue;
            }
            let (body, label) = v.split_once('|').map(|(a, b)| (a, b.trim())).unwrap_or((v, ""));
            let (kind, value) = body.split_once(':').unwrap_or(("key", body));
            // app 类型的参数写在值后面，用两个空格隔开
            let (value, args) = match kind.trim() {
                "app" | "launch" | "run" => {
                    let mut it = value.split("  ");
                    let path = it.next().unwrap_or("").to_string();
                    (path, it.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect::<Vec<_>>())
                }
                _ => (value.to_string(), vec![]),
            };
            match legacy_action(kind, &value, &args) {
                Ok(action) => mode.keys[n - 1] = crate::config::KeyBinding { label: label.into(), action },
                Err(e) => notes.push(t!("{mname} · K{n}：{e}，已留空", "{mname} · K{n}: {e}; left empty")),
            }
        } else if let Some(n) = k.strip_prefix("switch").and_then(|n| n.parse::<usize>().ok()) {
            if (1..=ckp::SWITCH_POSITIONS).contains(&n) {
                let (name, color) = v.split_once(',').unwrap_or((v, ""));
                mode.switch[n - 1].name = name.trim().into();
                if !color.trim().is_empty() {
                    mode.switch[n - 1].color = color.trim().into();
                }
            }
        } else if k == "models" {
            let list: Vec<ModelEntry> = v
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|n| ModelEntry { name: n.into(), action: Action::None })
                .collect();
            if !list.is_empty() {
                mode.models = list;
            }
        }
    }
    if !saw_any || config.modes.is_empty() {
        tbail!("认不出这个 .ckf 文件：里面没有任何模式（[profile.名称]）", "Unrecognized .ckf file: no modes ([profile.name]) found");
    }
    notes.insert(0, t!("从旧版 v{version} 配置转换而来", "Converted from a legacy v{version} config"));
    notes.push(tr("旧版没有的设置（灯效、旋钮、语音走向）使用默认值", "Settings missing from the legacy file (lights, knob, voice output) use defaults").into());
    Ok(Imported { config, voice: None, polish: None, source_version: version, legacy: true, notes, external: vec![] })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Settings;

    #[test]
    fn export_import_round_trip_keeps_behavior() {
        let mut config = Config::default();
        config.modes[0].keys[4] = crate::config::KeyBinding {
            label: "启动终端".into(),
            action: Action::LaunchApp { path: "wt.exe".into(), args: vec!["-d".into(), ".".into()] },
        };
        config.lights.error.color = "#123456".into();
        let settings = Settings::default();
        let text = export(&config, &settings.voice, &settings.polish);
        assert!(!text.to_lowercase().contains("apikey"));
        let back = import(text.as_bytes()).unwrap();
        assert_eq!(back.config, config);
        assert_eq!(back.config.diff_count(&config), 0);
        assert_eq!(back.voice.as_ref(), Some(&settings.voice));
        assert!(!back.legacy);
        assert_eq!(back.external.iter().filter(|e| e.contains("wt.exe")).count(), 1);
    }

    #[test]
    fn legacy_json_v3() {
        let text = r##"{
          "version": 3,
          "profiles": [{
            "name": "Claude Code",
            "keys": [
              {"label": "允许", "type": "key", "value": "1"},
              {"label": "命令", "type": "combo", "value": "Ctrl+Shift+P"},
              {"label": "清空", "type": "macro", "value": "text /clear; delay 50; enter"},
              {"label": "文档", "type": "url", "value": "https://example.com"},
              {"label": "怪", "type": "teleport", "value": "x"}
            ],
            "switch": [{"name": "Plan", "color": "#00ff00"}]
          }],
          "lights": {"brightness": 40}
        }"##;
        let r = import(text.as_bytes()).unwrap();
        assert!(r.legacy);
        let m = &r.config.modes[0];
        assert_eq!(m.id, "claude-code");
        assert_eq!(m.keys[0].action, Action::Key { key: "1".into() });
        assert_eq!(m.keys[1].action, Action::Combo { mods: vec![Mod::Ctrl, Mod::Shift], key: "p".into() });
        assert_eq!(
            m.keys[2].action,
            Action::Macro {
                steps: vec![
                    MacroStep::Text { text: "/clear".into() },
                    MacroStep::Delay { ms: 50 },
                    MacroStep::Key { mods: vec![], key: "enter".into() }
                ]
            }
        );
        assert_eq!(m.keys[4].action, Action::None);
        assert!(r.notes.iter().any(|n| n.contains("teleport")));
        assert_eq!(m.switch[0].name, "Plan");
        assert_eq!(r.config.lights.brightness, 40);
        assert_eq!(r.external.len(), 1);
    }

    #[test]
    fn legacy_ini_v2() {
        let text = "\u{feff}; CtrlVibe\n[general]\nversion=2\nbrightness=55\n\n[profile.Cursor]\nkey1=combo:ctrl+enter|接受\nkey2=app:C:\\Tools\\code.exe  --new-window|编辑器\nkey9=url:https://docs.cursor.com|文档\nswitch3=全自动,#ff0000\nmodels=Auto, GPT-5\n";
        let r = import(text.as_bytes()).unwrap();
        assert_eq!(r.source_version, 2);
        let m = &r.config.modes[0];
        assert_eq!(m.name, "Cursor");
        assert_eq!(m.keys[0].label, "接受");
        assert_eq!(
            m.keys[1].action,
            Action::LaunchApp { path: "C:\\Tools\\code.exe".into(), args: vec!["--new-window".into()] }
        );
        assert_eq!(m.switch[2].name, "全自动");
        assert_eq!(m.models.len(), 2);
        assert_eq!(r.config.lights.brightness, 55);
    }

    #[test]
    fn rejects_garbage() {
        assert!(import(b"hello world").is_err());
        assert!(import(b"{\"foo\":1}").is_err());
    }
}
