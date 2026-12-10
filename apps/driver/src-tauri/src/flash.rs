//! 开发者选项：把本地固件刷进键盘（调用 PlatformIO 自带的 esptool）。
//!
//! 两种方式由用户自己选：
//! - 快速：一次 esptool 调用（带 stub、921600 波特率），所有段一起写，几十秒完成；
//!   USB 不稳的板子容易写到一半掉线。
//! - 稳妥：用芯片 ROM 引导程序（--no-stub）、115200 波特率，应用按 64 KB 分块，
//!   每块单独连接、写入、校验，掉线只重试那一块。慢几倍，但能扛住 USB 复位。
//!
//! 刷写期间驱动暂停探测 USB 并断开当前连接，把串口让出来。

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use crate::i18n::tr;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const KEYBOARD_VID: u16 = 0x303A;
const KEYBOARD_PID: u16 = 0x1001;
/// FireBeetle 2 ESP32-S3 的闪存容量。ROM 引导程序默认按 2 MB 处理，超过 2 MB 的地址必须写明
const FLASH_SIZE: &str = "16MB";
const APP_OFFSET: u32 = 0x10000;
const CHUNK: usize = 64 * 1024;
const TRIES: u32 = 5;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlashMode {
    Fast,
    Safe,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub name: String,
    pub offset: u32,
    pub path: String,
    pub size: u64,
}

/// 刷写前的检查结果：要写哪些段、用哪个串口和工具；problems 非空时不能开始
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlashPlan {
    pub parts: Vec<Part>,
    pub port: Option<String>,
    pub python: Option<String>,
    pub esptool: Option<String>,
    pub problems: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// 0–100
    pub percent: f32,
    pub line: String,
}

fn pio_home() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("PLATFORMIO_CORE_DIR") {
        return Some(PathBuf::from(p));
    }
    ["USERPROFILE", "HOME"].iter().find_map(|v| std::env::var_os(v)).map(|h| PathBuf::from(h).join(".platformio"))
}

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let _ = cmd;
}

/// 能 import serial 的 Python：先找 PlatformIO 自带的，再找系统里的
fn find_python() -> Option<String> {
    let mut cands: Vec<String> = Vec::new();
    if let Some(h) = pio_home() {
        for rel in ["penv/Scripts/python.exe", "penv/python.exe", "penv/bin/python"] {
            let p = h.join(rel);
            if p.is_file() {
                cands.push(p.display().to_string());
            }
        }
    }
    cands.extend(["python", "python3", "py"].map(String::from));
    cands.into_iter().find(|c| {
        let mut cmd = Command::new(c);
        cmd.args(["-c", "import serial"]).stdout(Stdio::null()).stderr(Stdio::null());
        hide_window(&mut cmd);
        cmd.status().map_or(false, |s| s.success())
    })
}

fn find_esptool() -> Option<String> {
    let p = pio_home()?.join("packages").join("tool-esptoolpy").join("esptool.py");
    p.is_file().then(|| p.display().to_string())
}

/// 键盘的 USB 串口（VID 303A / PID 1001）
pub fn find_port() -> Option<String> {
    use tokio_serial::SerialPortType;
    tokio_serial::available_ports().ok()?.into_iter().find_map(|p| match &p.port_type {
        SerialPortType::UsbPort(u) if u.vid == KEYBOARD_VID && u.pid == KEYBOARD_PID => Some(p.port_name.clone()),
        _ => None,
    })
}

fn part(name: &str, offset: u32, path: &Path) -> Option<Part> {
    let size = std::fs::metadata(path).ok().filter(|m| m.is_file())?.len();
    Some(Part { name: name.into(), offset, path: path.display().to_string(), size })
}

/// 用户选的固件 → 要写的段。选的是 PlatformIO 的 firmware.bin 时，
/// 同目录的 bootloader.bin、partitions.bin 和框架里的 boot_app0.bin 一起写；其他 bin 只写到应用段
fn parts_for(input: &Path) -> Result<Vec<Part>> {
    let app = if input.is_dir() { input.join("firmware.bin") } else { input.to_path_buf() };
    let ext_ok = app.extension().and_then(|e| e.to_str()).map_or(false, |e| e.eq_ignore_ascii_case("bin"));
    if !ext_ok {
        bail!(t!("请选择 .bin 固件文件或 PlatformIO 编译目录", "Pick a .bin firmware file or a PlatformIO build folder"));
    }
    let app_part = part("firmware", APP_OFFSET, &app)
        .ok_or_else(|| anyhow!(t!("找不到固件文件", "Firmware file not found")))?;
    if app_part.size == 0 || app_part.size > MAX_FILE_BYTES {
        bail!(t!("固件大小不对（应在 0–16 MB 之间）", "Unexpected firmware size (should be 0–16 MB)"));
    }
    let mut parts = Vec::new();
    let is_pio = app.file_name().map_or(false, |n| n.eq_ignore_ascii_case("firmware.bin"));
    if let (true, Some(dir)) = (is_pio, app.parent()) {
        parts.extend(part("bootloader", 0x0, &dir.join("bootloader.bin")));
        parts.extend(part("partitions", 0x8000, &dir.join("partitions.bin")));
        if let Some(h) = pio_home() {
            let b = h.join("packages/framework-arduinoespressif32/tools/partitions/boot_app0.bin");
            parts.extend(part("boot_app0", 0xe000, &b));
        }
    }
    parts.push(app_part);
    Ok(parts)
}

/// 刷写前检查：选的文件、串口、Python 和 esptool 都要齐
pub fn plan(input: &Path) -> FlashPlan {
    let mut problems = Vec::new();
    let parts = parts_for(input).unwrap_or_else(|e| {
        problems.push(format!("{e:#}"));
        Vec::new()
    });
    let port = find_port();
    if port.is_none() {
        problems.push(tr("没找到键盘的 USB 串口，请用数据线连上键盘", "Keyboard USB port not found; connect it with a data cable").into());
    }
    let python = find_python();
    if python.is_none() {
        problems.push(tr("没找到带 pyserial 的 Python（PlatformIO 自带的或系统里的）", "No Python with pyserial found (PlatformIO's or the system one)").into());
    }
    let esptool = find_esptool();
    if esptool.is_none() {
        problems.push(tr("没找到 esptool，请先安装 PlatformIO", "esptool not found; install PlatformIO first").into());
    }
    FlashPlan { parts, port, python, esptool, problems }
}

// ———————————————————— 执行刷写 ————————————————————

/// 跑一次 esptool，逐行回调输出（进度行用 \r 刷新，也按行切）。返回（是否校验通过，最后一条有用的输出）
fn esptool(py: &str, et: &str, args: &[String], on_line: &mut dyn FnMut(&str)) -> Result<(bool, String)> {
    let mut cmd = Command::new(py);
    cmd.arg(et).args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let mut child = cmd.spawn().context(tr("启动 esptool 失败", "Failed to start esptool"))?;
    let mut err = child.stderr.take().ok_or_else(|| anyhow!("no stderr"))?;
    let err_t = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let out = BufReader::new(child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?);
    let (mut line, mut verified, mut last) = (Vec::new(), false, String::new());
    for b in out.bytes() {
        let Ok(b) = b else { break };
        if b == b'\r' || b == b'\n' {
            if !line.is_empty() {
                let s = String::from_utf8_lossy(&line).trim().to_string();
                line.clear();
                if s.is_empty() {
                    continue;
                }
                if s.contains("Hash of data verified") {
                    verified = true;
                }
                on_line(&s);
                last = s;
            }
        } else {
            line.push(b);
        }
    }
    let _ = child.wait();
    let stderr = err_t.join().unwrap_or_default();
    let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).map(str::to_string).unwrap_or(last);
    Ok((verified, tail))
}

/// 「Writing at 0x... (37 %)」里的百分比
fn pct(s: &str) -> Option<f32> {
    let end = s.rfind(" %)")?;
    let start = s[..end].rfind('(')? + 1;
    s[start..end].trim().parse().ok()
}

/// 键盘复位后串口会消失一会儿，等它回来（串口号可能变）
fn wait_port(timeout: Duration) -> Option<String> {
    let t = Instant::now();
    loop {
        if let Some(p) = find_port() {
            return Some(p);
        }
        if t.elapsed() >= timeout {
            return None;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

fn args(port: &str, baud: u32, after: &str, stub: bool, writes: &[(u32, String)]) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "--chip".into(), "esp32s3".into(), "--port".into(), port.into(), "--baud".into(), baud.to_string(),
        "--before".into(), "default_reset".into(), "--after".into(), after.into(),
    ];
    if !stub {
        a.push("--no-stub".into());
    }
    a.extend(["write_flash", "-z", "--flash_size", FLASH_SIZE].map(String::from));
    for (off, path) in writes {
        a.push(format!("0x{off:x}"));
        a.push(path.clone());
    }
    a
}

fn percent(done: u64, cur: f32, total: u64) -> f32 {
    ((done as f32 + cur) / total as f32 * 100.0).min(100.0)
}

/// 按计划刷写。阻塞执行，调用方放到 blocking 线程里
pub fn run(plan: &FlashPlan, mode: FlashMode, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    if !plan.problems.is_empty() {
        bail!(plan.problems.join("; "));
    }
    let py = plan.python.as_deref().ok_or_else(|| anyhow!("python"))?;
    let et = plan.esptool.as_deref().ok_or_else(|| anyhow!("esptool"))?;
    let port = plan.port.as_deref().ok_or_else(|| anyhow!("port"))?;
    let total = plan.parts.iter().map(|p| p.size).sum::<u64>().max(1);
    match mode {
        FlashMode::Fast => fast(py, et, port, &plan.parts, total, emit),
        FlashMode::Safe => safe(py, et, &plan.parts, total, emit),
    }
}

fn fast(py: &str, et: &str, port: &str, parts: &[Part], total: u64, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    let writes: Vec<(u32, String)> = parts.iter().map(|p| (p.offset, p.path.clone())).collect();
    let (mut idx, mut done) = (0usize, 0u64);
    let (_, tail) = esptool(py, et, &args(port, 921_600, "hard_reset", true, &writes), &mut |l| {
        if l.contains("Hash of data verified") && idx < parts.len() {
            done += parts[idx].size;
            idx += 1;
        }
        let cur = pct(l).map_or(0.0, |p| parts.get(idx).map_or(0.0, |x| x.size as f32 * p / 100.0));
        emit(Progress { percent: percent(done, cur, total), line: l.into() });
    })?;
    if idx < parts.len() {
        bail!(t!("快速刷写失败：{tail}。USB 不稳时请改用稳妥模式", "Fast flash failed: {tail}. Use safe mode if the USB link is unstable"));
    }
    Ok(())
}

fn safe(py: &str, et: &str, parts: &[Part], total: u64, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    let dir = std::env::temp_dir().join("ctrlvibe-flash");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    // 小段整段写，大段（应用）按 64 KB 切开
    let mut jobs: Vec<(u32, String, u64)> = Vec::new();
    for p in parts {
        if p.size as usize <= CHUNK {
            jobs.push((p.offset, p.path.clone(), p.size));
            continue;
        }
        let data = std::fs::read(&p.path)?;
        for (i, c) in data.chunks(CHUNK).enumerate() {
            let f = dir.join(format!("{}_{i:03}.bin", p.name));
            std::fs::write(&f, c)?;
            jobs.push((p.offset + (i * CHUNK) as u32, f.display().to_string(), c.len() as u64));
        }
    }
    let n = jobs.len();
    let mut done = 0u64;
    for (k, (off, path, size)) in jobs.iter().enumerate() {
        let after = if k + 1 == n { "hard_reset" } else { "no_reset" };
        let label = format!("[{}/{n}] 0x{off:x}", k + 1);
        let (mut ok, mut why) = (false, String::new());
        for t in 1..=TRIES {
            let Some(port) = wait_port(Duration::from_secs(10)) else {
                why = tr("串口没有回来", "The serial port did not come back").into();
                continue;
            };
            let (v, tail) = esptool(py, et, &args(&port, 115_200, after, false, &[(*off, path.clone())]), &mut |l| {
                let cur = pct(l).map_or(0.0, |p| *size as f32 * p / 100.0);
                emit(Progress { percent: percent(done, cur, total), line: format!("{label} {l}") });
            })?;
            if v {
                ok = true;
                break;
            }
            why = tail;
            emit(Progress { percent: percent(done, 0.0, total), line: t!("{label} 第 {t} 次失败：{why}", "{label} try {t} failed: {why}") });
            std::thread::sleep(Duration::from_secs(2));
        }
        if !ok {
            let _ = std::fs::remove_dir_all(&dir);
            bail!(t!("{label} 写入失败（已重试 {TRIES} 次）：{why}", "{label} failed after {TRIES} tries: {why}"));
        }
        done += size;
    }
    let _ = std::fs::remove_dir_all(&dir);
    emit(Progress { percent: 100.0, line: tr("全部写入并校验通过", "All written and verified").into() });
    Ok(())
}
