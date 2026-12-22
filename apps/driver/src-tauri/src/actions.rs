//! 执行按键动作、写入文字。
//!
//! 所有模拟输入都排进同一个线程依次执行，宏和粘贴不会互相穿插。
//! 文字一律用「放进剪贴板 → 模拟 Ctrl+V / ⌘V → 恢复剪贴板」写入，不逐字模拟打字：
//! 中文输入法处于组词状态时逐字打字会被打乱。

use crate::config::{Action, MacroStep, Mod};
use anyhow::{anyhow, Result};
use enigo::{Direction, Enigo, Key, Keyboard, Settings};
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

pub enum Job {
    Press { mods: Vec<Mod>, key: String },
    Release { mods: Vec<Mod>, key: String },
    Macro(Vec<MacroStep>),
    Paste { text: String, enter: bool, done: Option<mpsc::Sender<Result<()>>> },
    ToClipboard { text: String },
    CopySelection { done: mpsc::Sender<Result<String>> },
}

#[derive(Clone)]
pub struct Input {
    tx: mpsc::Sender<Job>,
}

impl Input {
    pub fn start() -> Self {
        let (tx, rx) = mpsc::channel::<Job>();
        thread::Builder::new()
            .name("ctrlvibe-input".into())
            .spawn(move || worker(rx))
            .expect("无法启动输入线程");
        Input { tx }
    }

    pub fn send(&self, job: Job) {
        let _ = self.tx.send(job);
    }

    /// 按下时执行。单键和组合键按下不放，等键盘松开再松开，这样按住可以连发
    pub fn action_down(&self, action: &Action) -> Result<()> {
        match action {
            Action::None => {}
            Action::Key { key } => self.send(Job::Press { mods: vec![], key: key.clone() }),
            Action::Combo { mods, key } => self.send(Job::Press { mods: mods.clone(), key: key.clone() }),
            Action::Macro { steps } => self.send(Job::Macro(steps.clone())),
            Action::LaunchApp { path, args } => launch(path, args)?,
            Action::OpenUrl { url } => open_url(url)?,
        }
        Ok(())
    }

    pub fn action_up(&self, action: &Action) {
        match action {
            Action::Key { key } => self.send(Job::Release { mods: vec![], key: key.clone() }),
            Action::Combo { mods, key } => self.send(Job::Release { mods: mods.clone(), key: key.clone() }),
            _ => {}
        }
    }

    /// 一次完整执行（按下并松开），给旋钮、拨杆、模型切换用
    pub fn action_tap(&self, action: &Action) -> Result<()> {
        self.action_down(action)?;
        self.action_up(action);
        Ok(())
    }

    pub async fn paste(&self, text: String, enter: bool) -> Result<()> {
        let (tx, rx) = mpsc::channel();
        self.send(Job::Paste { text, enter, done: Some(tx) });
        tokio::task::spawn_blocking(move || rx.recv().unwrap_or_else(|_| Err(tanyhow!("输入线程已退出", "Input thread has exited"))))
            .await
            .map_err(|e| anyhow!(e))?
    }

    pub async fn copy_selection(&self) -> Result<String> {
        let (tx, rx) = mpsc::channel();
        self.send(Job::CopySelection { done: tx });
        tokio::task::spawn_blocking(move || rx.recv().unwrap_or_else(|_| Err(tanyhow!("输入线程已退出", "Input thread has exited"))))
            .await
            .map_err(|e| anyhow!(e))?
    }
}

fn worker(rx: mpsc::Receiver<Job>) {
    let mut enigo: Option<Enigo> = None;
    for job in rx {
        if enigo.is_none() {
            match Enigo::new(&Settings::default()) {
                Ok(e) => enigo = Some(e),
                Err(e) => {
                    log::error!("无法模拟键盘输入：{e}");
                    fail(job, tanyhow!("无法模拟键盘输入：{e}", "Cannot simulate keyboard input: {e}"));
                    continue;
                }
            }
        }
        let e = enigo.as_mut().unwrap();
        match job {
            Job::Press { mods, key } => {
                if let Err(err) = press(e, &mods, &key, Direction::Press) {
                    log::warn!("按键失败：{err}");
                }
            }
            Job::Release { mods, key } => {
                let _ = press(e, &mods, &key, Direction::Release);
            }
            Job::Macro(steps) => {
                if let Err(err) = run_macro(e, &steps) {
                    log::warn!("宏执行失败：{err}");
                }
            }
            Job::Paste { text, enter, done } => {
                let r = paste(e, &text, enter);
                if let Some(d) = done {
                    let _ = d.send(r);
                }
            }
            Job::ToClipboard { text } => {
                if let Ok(mut cb) = arboard::Clipboard::new() {
                    let _ = cb.set_text(text);
                }
            }
            Job::CopySelection { done } => {
                let _ = done.send(copy_selection(e));
            }
        }
    }
}

fn fail(job: Job, err: anyhow::Error) {
    match job {
        Job::Paste { done: Some(d), .. } => {
            let _ = d.send(Err(err));
        }
        Job::CopySelection { done } => {
            let _ = done.send(Err(err));
        }
        _ => {}
    }
}

pub fn mod_key(m: Mod) -> Key {
    match m {
        Mod::Ctrl => Key::Control,
        Mod::Shift => Key::Shift,
        Mod::Alt => Key::Alt,
        Mod::Meta => Key::Meta,
        #[cfg(target_os = "macos")]
        Mod::Mod => Key::Meta,
        #[cfg(not(target_os = "macos"))]
        Mod::Mod => Key::Control,
    }
}

/// 键名 → enigo 的 Key。键名统一小写，见 docs/KEYS.md
pub fn parse_key(name: &str) -> Result<Key> {
    let n = name.trim().to_lowercase();
    let k = match n.as_str() {
        // 单独的修饰键也能当作按键（输入法的语音快捷键常常就是单按 Ctrl / Alt）
        "ctrl" | "control" => Key::Control,
        "shift" => Key::Shift,
        "alt" | "option" => Key::Alt,
        "meta" | "cmd" | "command" | "win" | "super" => Key::Meta,
        "enter" | "return" => Key::Return,
        "esc" | "escape" => Key::Escape,
        "tab" => Key::Tab,
        "space" => Key::Space,
        "backspace" => Key::Backspace,
        "delete" | "del" => Key::Delete,
        "up" => Key::UpArrow,
        "down" => Key::DownArrow,
        "left" => Key::LeftArrow,
        "right" => Key::RightArrow,
        "home" => Key::Home,
        "end" => Key::End,
        "pageup" => Key::PageUp,
        "pagedown" => Key::PageDown,
        "capslock" => Key::CapsLock,
        "volumeup" => Key::VolumeUp,
        "volumedown" => Key::VolumeDown,
        "mute" | "volumemute" => Key::VolumeMute,
        "playpause" => Key::MediaPlayPause,
        "next" => Key::MediaNextTrack,
        "prev" => Key::MediaPrevTrack,
        _ => {
            if let Some(num) = n.strip_prefix('f').and_then(|x| x.parse::<u8>().ok()) {
                return f_key(num);
            }
            let mut chars = n.chars();
            match (chars.next(), chars.next()) {
                (Some(c), None) => unicode_key(c),
                _ => tbail!("认不出按键「{name}」", "Unknown key \"{name}\""),
            }
        }
    };
    Ok(k)
}

/// 单个字符对应的按键。
/// macOS：enigo 处理 Key::Unicode 时要反查当前键盘布局（HIToolbox），这组接口必须在主线程调用，
/// 而输入线程不是主线程，会直接触发断言（SIGTRAP）让整个进程崩溃。
/// 所以改用 ANSI 物理键码，完全不碰布局接口。
#[cfg(target_os = "macos")]
fn unicode_key(c: char) -> Key {
    let code: Option<u32> = match c {
        'a' => Some(0x00), 's' => Some(0x01), 'd' => Some(0x02), 'f' => Some(0x03), 'h' => Some(0x04),
        'g' => Some(0x05), 'z' => Some(0x06), 'x' => Some(0x07), 'c' => Some(0x08), 'v' => Some(0x09),
        'b' => Some(0x0B), 'q' => Some(0x0C), 'w' => Some(0x0D), 'e' => Some(0x0E), 'r' => Some(0x0F),
        'y' => Some(0x10), 't' => Some(0x11), '1' => Some(0x12), '2' => Some(0x13), '3' => Some(0x14),
        '4' => Some(0x15), '6' => Some(0x16), '5' => Some(0x17), '=' => Some(0x18), '9' => Some(0x19),
        '7' => Some(0x1A), '-' => Some(0x1B), '8' => Some(0x1C), '0' => Some(0x1D), ']' => Some(0x1E),
        'o' => Some(0x1F), 'u' => Some(0x20), '[' => Some(0x21), 'i' => Some(0x22), 'p' => Some(0x23),
        'l' => Some(0x25), 'j' => Some(0x26), '\'' => Some(0x27), 'k' => Some(0x28), ';' => Some(0x29),
        '\\' => Some(0x2A), ',' => Some(0x2B), '/' => Some(0x2C), 'n' => Some(0x2D), 'm' => Some(0x2E),
        '.' => Some(0x2F), '`' => Some(0x32),
        _ => None,
    };
    match code {
        Some(k) => Key::Other(k),
        None => Key::Unicode(c),
    }
}

#[cfg(not(target_os = "macos"))]
fn unicode_key(c: char) -> Key {
    Key::Unicode(c)
}

fn f_key(n: u8) -> Result<Key> {
    Ok(match n {
        1 => Key::F1,
        2 => Key::F2,
        3 => Key::F3,
        4 => Key::F4,
        5 => Key::F5,
        6 => Key::F6,
        7 => Key::F7,
        8 => Key::F8,
        9 => Key::F9,
        10 => Key::F10,
        11 => Key::F11,
        12 => Key::F12,
        13 => Key::F13,
        14 => Key::F14,
        15 => Key::F15,
        16 => Key::F16,
        17 => Key::F17,
        18 => Key::F18,
        19 => Key::F19,
        20 => Key::F20,
        _ => tbail!("只支持 F1–F20", "Only F1–F20 are supported"),
    })
}

fn press(e: &mut Enigo, mods: &[Mod], key: &str, dir: Direction) -> Result<()> {
    let k = parse_key(key)?;
    match dir {
        Direction::Press => {
            for m in mods {
                e.key(mod_key(*m), Direction::Press)?;
            }
            e.key(k, Direction::Press)?;
        }
        _ => {
            e.key(k, Direction::Release)?;
            for m in mods.iter().rev() {
                e.key(mod_key(*m), Direction::Release)?;
            }
        }
    }
    Ok(())
}

fn tap(e: &mut Enigo, mods: &[Mod], key: &str) -> Result<()> {
    press(e, mods, key, Direction::Press)?;
    thread::sleep(Duration::from_millis(12));
    press(e, mods, key, Direction::Release)
}

fn run_macro(e: &mut Enigo, steps: &[MacroStep]) -> Result<()> {
    for step in steps {
        match step {
            MacroStep::Key { mods, key } => tap(e, mods, key)?,
            MacroStep::Text { text } => paste(e, text, false)?,
            MacroStep::Delay { ms } => thread::sleep(Duration::from_millis((*ms).min(10_000) as u64)),
        }
        thread::sleep(Duration::from_millis(15));
    }
    Ok(())
}

/// 全局快捷键触发时用户的修饰键可能还按着，先松开，免得 Ctrl+C 变成 Ctrl+Alt+C
fn release_modifiers(e: &mut Enigo) {
    for k in [Key::Shift, Key::Control, Key::Alt, Key::Meta] {
        let _ = e.key(k, Direction::Release);
    }
}

fn paste_combo(e: &mut Enigo) -> Result<()> {
    tap(e, &[Mod::Mod], "v")
}

fn paste(e: &mut Enigo, text: &str, enter: bool) -> Result<()> {
    let mut cb = arboard::Clipboard::new().map_err(|err| tanyhow!("打不开剪贴板：{err}", "Cannot open the clipboard: {err}"))?;
    let previous = cb.get_text().ok();
    cb.set_text(text.to_string()).map_err(|err| tanyhow!("写不进剪贴板：{err}", "Cannot write to the clipboard: {err}"))?;
    thread::sleep(Duration::from_millis(40));
    paste_combo(e)?;
    // 等目标程序把剪贴板读走再恢复
    thread::sleep(Duration::from_millis(180));
    if enter {
        tap(e, &[], "enter")?;
    }
    thread::sleep(Duration::from_millis(150));
    if let Some(prev) = previous {
        let _ = cb.set_text(prev);
    }
    Ok(())
}

fn copy_selection(e: &mut Enigo) -> Result<String> {
    release_modifiers(e);
    let mut cb = arboard::Clipboard::new().map_err(|err| tanyhow!("打不开剪贴板：{err}", "Cannot open the clipboard: {err}"))?;
    let previous = cb.get_text().ok();
    let _ = cb.clear();
    thread::sleep(Duration::from_millis(30));
    tap(e, &[Mod::Mod], "c")?;
    let mut text = String::new();
    for _ in 0..20 {
        thread::sleep(Duration::from_millis(30));
        if let Ok(t) = cb.get_text() {
            if !t.is_empty() {
                text = t;
                break;
            }
        }
    }
    if let Some(prev) = previous {
        let _ = cb.set_text(prev);
    }
    if text.trim().is_empty() {
        tbail!("没有取到选中的文字：先用输入法说出文字并选中它", "No selected text: dictate with the IME first and select it");
    }
    Ok(text)
}

fn launch(path: &str, args: &[String]) -> Result<()> {
    let path = path.trim();
    if path.is_empty() {
        tbail!("没有填写要启动的应用", "No app to launch");
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if path.ends_with(".app") || !path.contains('/') {
            cmd.arg("-a");
        }
        cmd.arg(path);
        if !args.is_empty() {
            cmd.arg("--args").args(args);
        }
        cmd.spawn().map_err(|e| tanyhow!("启动 {path} 失败：{e}", "Failed to launch {path}: {e}"))?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let lower = path.to_lowercase();
        if args.is_empty() && !lower.ends_with(".exe") {
            // 快捷方式、文档、shell:AppsFolder\… 这类交给资源管理器打开；不经过 cmd，路径里的特殊字符不会被解释
            std::process::Command::new("explorer.exe")
                .arg(path)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| tanyhow!("启动 {path} 失败：{e}", "Failed to launch {path}: {e}"))?;
        } else {
            std::process::Command::new(path).args(args).spawn().map_err(|e| tanyhow!("启动 {path} 失败：{e}", "Failed to launch {path}: {e}"))?;
        }
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        std::process::Command::new(path).args(args).spawn().map_err(|e| tanyhow!("启动 {path} 失败：{e}", "Failed to launch {path}: {e}"))?;
    }
    Ok(())
}

pub fn open_url(url: &str) -> Result<()> {
    let url = url.trim();
    let lower = url.to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        tbail!("只能打开 http:// 或 https:// 开头的网址", "Only http:// or https:// URLs can be opened");
    }
    open_external(url)
}

/// 用系统默认方式打开网址或系统设置页（ms-settings:、x-apple.systempreferences:）
pub fn open_external(target: &str) -> Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // rundll32 不经过 cmd，网址里的 & 不会被当成命令分隔符
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| tanyhow!("打不开 {target}：{e}", "Cannot open {target}: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open").arg(target).spawn().map_err(|e| tanyhow!("打不开 {target}：{e}", "Cannot open {target}: {e}"))?;
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        std::process::Command::new("xdg-open").arg(target).spawn().map_err(|e| tanyhow!("打不开 {target}：{e}", "Cannot open {target}: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_names() {
        assert!(matches!(parse_key("Enter").unwrap(), Key::Return));
        assert!(matches!(parse_key("f12").unwrap(), Key::F12));
        #[cfg(not(target_os = "macos"))]
        {
            assert!(matches!(parse_key("p").unwrap(), Key::Unicode('p')));
            assert!(matches!(parse_key("`").unwrap(), Key::Unicode('`')));
        }
        #[cfg(target_os = "macos")]
        {
            assert!(matches!(parse_key("v").unwrap(), Key::Other(0x09)));
            assert!(matches!(parse_key("`").unwrap(), Key::Other(0x32)));
        }
        assert!(parse_key("hello").is_err());
    }

    #[test]
    fn url_scheme_is_restricted() {
        assert!(open_url("file:///etc/passwd").is_err());
        assert!(open_url("javascript:alert(1)").is_err());
    }
}
