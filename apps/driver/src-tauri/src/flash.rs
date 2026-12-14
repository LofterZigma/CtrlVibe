//! 开发者选项：把本地固件刷进键盘（调用 esptool 独立可执行文件）。
//!
//! esptool 按需下载到 app_config_dir/esptool/，不打包进安装包，跨平台通用。
//! boot_app0.bin 打包在驱动安装包里（tauri resource）。
//!
//! 刷写两种方式：
//! - 快速：一次 esptool 调用（921600 波特率），所有段一起写，几十秒完成
//! - 稳妥：ROM 引导程序（--no-stub）、115200 波特率，按 64 KB 分块，掉线只重试那一块

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use crate::i18n::tr;
use tauri::Emitter;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const KEYBOARD_VID: u16 = 0x303A;
const KEYBOARD_PIDS: [u16; 2] = [0x1001, 0x4301];
/// 新固件（USB 复合设备：串口 + 麦克风）用 TinyUSB 的 CDC，不是芯片自带的 USB 串口/JTAG
const KEYBOARD_PID_OTG: u16 = 0x4301;
/// 芯片自带的 USB 串口/JTAG：旧固件和 ROM 下载模式
const KEYBOARD_PID_ROM: u16 = 0x1001;
const FLASH_SIZE: &str = "16MB";
const APP_OFFSET: u32 = 0x10000;
const CHUNK: usize = 64 * 1024;
const TRIES: u32 = 5;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const ESPTOOL_VERSION: &str = "v5.7.0";

// ———————————————————— 平台检测 ————————————————————

/// 当前平台对应的 esptool release 资产信息
pub struct EsptoolAsset {
    /// GitHub release 资产文件名，如 esptool-v5.7.0-windows-amd64.zip
    pub filename: String,
    /// 压缩包内可执行文件的相对路径
    pub inner_path: String,
    /// 解压后本地保存的可执行文件名
    pub exe_name: String,
}

pub fn esptool_asset() -> EsptoolAsset {
    let ver = ESPTOOL_VERSION;
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    return EsptoolAsset {
        filename: format!("esptool-{ver}-windows-amd64.zip"),
        inner_path: format!("esptool-{ver}-windows-amd64/esptool.exe"),
        exe_name: "esptool.exe".into(),
    };
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    return EsptoolAsset {
        filename: format!("esptool-{ver}-macos-arm64.tar.gz"),
        inner_path: format!("esptool-{ver}-macos-arm64/esptool"),
        exe_name: "esptool".into(),
    };
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    return EsptoolAsset {
        filename: format!("esptool-{ver}-macos-amd64.tar.gz"),
        inner_path: format!("esptool-{ver}-macos-amd64/esptool"),
        exe_name: "esptool".into(),
    };
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    return EsptoolAsset {
        filename: format!("esptool-{ver}-linux-amd64.tar.gz"),
        inner_path: format!("esptool-{ver}-linux-amd64/esptool"),
        exe_name: "esptool".into(),
    };
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    return EsptoolAsset {
        filename: format!("esptool-{ver}-linux-aarch64.tar.gz"),
        inner_path: format!("esptool-{ver}-linux-aarch64/esptool"),
        exe_name: "esptool".into(),
    };
    #[allow(unreachable_code)]
    EsptoolAsset {
        filename: format!("esptool-{ver}-linux-amd64.tar.gz"),
        inner_path: format!("esptool-{ver}-linux-amd64/esptool"),
        exe_name: "esptool".into(),
    }
}

pub fn esptool_exe(esptool_dir: &Path) -> PathBuf {
    esptool_dir.join(esptool_asset().exe_name)
}

// ———————————————————— 数据结构 ————————————————————

#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FlashMode { Fast, Safe }

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    pub name: String,
    pub offset: u32,
    pub path: String,
    pub size: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlashPlan {
    pub parts: Vec<Part>,
    pub port: Option<String>,
    pub esptool: Option<String>,
    /// 当前平台应该下载的文件名，供前端展示
    pub esptool_asset: String,
    pub problems: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub percent: f32,
    pub line: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EsptoolDlProgress {
    pub done: u64,
    pub total: u64,
    pub source: String,
}

// ———————————————————— 下载 esptool ————————————————————

fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let _ = cmd;
}

/// 从 zip 压缩包里取出 inner_path 指向的文件，写到 dest。zip 里所有条目都可能带 esptool-vX.Y.Z-<platform>/ 目录前缀，
/// 所以按文件名匹配而不是完整路径匹配
fn extract_zip_inner(src: &Path, inner_path: &str, dest: &Path) -> Result<()> {
    let file = std::fs::File::open(src).context(tr("打开压缩包失败", "Failed to open the archive"))?;
    let mut zip = zip::ZipArchive::new(BufReader::new(file))
        .context(tr("读取 zip 失败", "Failed to read the zip"))?;
    let want = inner_path.rsplit('/').next().unwrap_or(inner_path);
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().rsplit('/').next().unwrap_or("");
        if !name.eq_ignore_ascii_case(want) {
            continue;
        }
        let mut out = std::fs::File::create(dest)?;
        std::io::copy(&mut entry, &mut out)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dest, std::fs::Permissions::from_mode(0o755));
        }
        return Ok(());
    }
    bail!(t!("压缩包里没有 {want}", "{want} not found in the archive"))
}

/// 从 tar.gz 里取出 inner_path 指向的文件，写到 dest（同上按文件名匹配）
fn extract_targz_inner(src: &Path, inner_path: &str, dest: &Path) -> Result<()> {
    let file = std::fs::File::open(src).context(tr("打开压缩包失败", "Failed to open the archive"))?;
    let gz = flate2::read::GzDecoder::new(BufReader::new(file));
    let mut tar = tar::Archive::new(gz);
    let want = inner_path.rsplit('/').next().unwrap_or(inner_path);
    for entry in tar.entries()? {
        let mut entry = entry?;
        if !entry.header().entry_type().is_file() {
            continue;
        }
        let path = entry.path()?.to_string_lossy().into_owned();
        let name = path.rsplit('/').next().unwrap_or("").to_string();
        if !name.eq_ignore_ascii_case(want) {
            continue;
        }
        let mut out = std::fs::File::create(dest)?;
        std::io::copy(&mut entry, &mut out)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dest, std::fs::Permissions::from_mode(0o755));
        }
        return Ok(());
    }
    bail!(t!("压缩包里没有 {want}", "{want} not found in the archive"))
}

/// 检查已下载的 esptool 能否运行（打印版本号）
fn esptool_ok(exe: &Path) -> bool {
    esptool_probe(exe).is_ok()
}

/// 同 esptool_ok，但失败时返回具体原因（启动错误，或退出码加 stderr）
fn esptool_probe(exe: &Path) -> std::result::Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.arg("version").stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(())
    } else {
        let msg = String::from_utf8_lossy(&out.stderr);
        Err(format!("exit {:?}: {}", out.status.code(), msg.trim()))
    }
}

/// esptool 是否已下载（可执行文件和完成标记都在）
pub fn esptool_installed(esptool_dir: &Path) -> bool {
    esptool_exe(esptool_dir).is_file() && esptool_dir.join(format!("{}.ok", ESPTOOL_VERSION)).is_file()
}

/// 实际运行一次 esptool version，成功返回版本文本，失败返回原因
pub fn esptool_verify(esptool_dir: &Path) -> std::result::Result<String, String> {
    let exe = esptool_exe(esptool_dir);
    if !exe.is_file() {
        return Err(tr("esptool 尚未下载", "esptool is not downloaded").to_string());
    }
    let mut cmd = Command::new(&exe);
    cmd.arg("version").stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        let text = String::from_utf8_lossy(&out.stdout);
        let line = text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()).last().unwrap_or("");
        Ok(line.to_string())
    } else {
        let msg = String::from_utf8_lossy(&out.stderr);
        Err(format!("exit {:?}: {}", out.status.code(), msg.trim()))
    }
}

/// 删除已下载的 esptool（可执行文件和完成标记）
pub fn esptool_remove(esptool_dir: &Path) -> std::io::Result<()> {
    let exe = esptool_exe(esptool_dir);
    if exe.is_file() {
        std::fs::remove_file(&exe)?;
    }
    let marker = esptool_dir.join(format!("{}.ok", ESPTOOL_VERSION));
    if marker.is_file() {
        std::fs::remove_file(&marker)?;
    }
    Ok(())
}

/// 下载当前平台版 esptool 到 esptool_dir。已能运行时直接返回路径。
/// 下载源：GitHub release 直链，备选 ghproxy 镜像。
pub async fn download_esptool(
    app: &tauri::AppHandle,
    esptool_dir: &Path,
) -> Result<PathBuf> {
    use futures::StreamExt;
    use std::io::Write;

    std::fs::create_dir_all(esptool_dir)?;
    let asset = esptool_asset();
    let exe = esptool_exe(esptool_dir);
    let marker = esptool_dir.join(format!("{}.ok", ESPTOOL_VERSION));
    if exe.is_file() && marker.is_file() && esptool_ok(&exe) {
        return Ok(exe);
    }

    let base = format!(
        "https://github.com/espressif/esptool/releases/download/{}/{}",
        ESPTOOL_VERSION, asset.filename
    );
    let sources = [
        base.clone(),
        format!("https://ghproxy.net/{}", base),
        format!("https://gh-proxy.com/{}", base),
    ];
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(600))
        .build()?;
    let archive = esptool_dir.join(&asset.filename);

    let mut last_err = String::new();
    'outer: for source in &sources {
        let _ = app.emit("core://esptool-dl-progress", &EsptoolDlProgress {
            done: 0, total: 0, source: source.clone(),
        });
        let resp = match client.get(source).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => { last_err = format!("HTTP {}", r.status()); continue; }
            Err(e) => { last_err = e.to_string(); continue; }
        };
        let total = resp.content_length().unwrap_or(0);
        let mut stream = resp.bytes_stream();
        let tmp = archive.with_extension("part");
        let mut file = match std::fs::File::create(&tmp) {
            Ok(f) => f,
            Err(e) => { last_err = e.to_string(); continue; }
        };
        let mut done: u64 = 0;
        loop {
            match stream.next().await {
                Some(Ok(chunk)) => {
                    if let Err(e) = file.write_all(&chunk) {
                        last_err = e.to_string();
                        continue 'outer;
                    }
                    done += chunk.len() as u64;
                    let _ = app.emit("core://esptool-dl-progress", &EsptoolDlProgress {
                        done, total, source: source.clone(),
                    });
                }
                Some(Err(e)) => { last_err = e.to_string(); continue 'outer; }
                None => break,
            }
        }
        drop(file);
        let _ = std::fs::rename(&tmp, &archive);
        let extracted = esptool_dir.join(format!("dl-{}", asset.exe_name));
        let unpack = if asset.filename.ends_with(".zip") {
            extract_zip_inner(&archive, &asset.inner_path, &extracted)
        } else {
            extract_targz_inner(&archive, &asset.inner_path, &extracted)
        };
        // 包已下载完成：之后的解压 / 校验失败不是网络问题，换源重下没有意义，直接报出原因
        if let Err(e) = unpack {
            let _ = std::fs::remove_file(&archive);
            bail!("{}: {e:#}", tr("解压 esptool 失败", "Failed to extract esptool"));
        }
        let _ = std::fs::rename(&extracted, &exe);
        let _ = std::fs::remove_file(&archive);
        match esptool_probe(&exe) {
            Ok(()) => {
                let _ = std::fs::write(&marker, b"ok");
                return Ok(exe);
            }
            Err(e) => bail!("{}: {e}", tr("下载的 esptool 无法运行", "The downloaded esptool does not run")),
        }
    }
    bail!(t!("下载 esptool 失败：{last_err}", "Failed to download esptool: {last_err}"))
}

// ———————————————————— 串口 / 计划检查 ————————————————————

/// 键盘的 USB 串口（VID 303A，PID 1001 或新固件的 4301）
pub fn find_port() -> Option<String> {
    use tokio_serial::SerialPortType;
    tokio_serial::available_ports().ok()?.into_iter().find_map(|p| match &p.port_type {
        SerialPortType::UsbPort(u) if u.vid == KEYBOARD_VID && KEYBOARD_PIDS.contains(&u.pid) => Some(p.port_name.clone()),
        _ => None,
    })
}

fn part(name: &str, offset: u32, path: &Path) -> Option<Part> {
    let size = std::fs::metadata(path).ok().filter(|m| m.is_file())?.len();
    Some(Part { name: name.into(), offset, path: path.display().to_string(), size })
}

/// 用户选的固件 → 要写的段。
/// 选 firmware.bin 时，同目录的 bootloader.bin / partitions.bin 和内置 boot_app0.bin 一起写；
/// 其他 bin 只写应用段（0x10000）。
fn parts_for(input: &Path, resource_dir: &Path) -> Result<Vec<Part>> {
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
        let b = resource_dir.join("bin/boot_app0.bin");
        parts.extend(part("boot_app0", 0xe000, &b));
    }
    parts.push(app_part);
    Ok(parts)
}

/// 刷写前检查。resource_dir 用于找 boot_app0.bin；esptool_dir 用于找已下载的 esptool。
pub fn plan(input: &Path, resource_dir: &Path, esptool_dir: &Path) -> FlashPlan {
    let mut problems = Vec::new();
    let parts = parts_for(input, resource_dir).unwrap_or_else(|e| {
        problems.push(format!("{e:#}"));
        Vec::new()
    });
    let port = find_port();
    if port.is_none() {
        problems.push(tr("没找到键盘的 USB 串口，请用数据线连上键盘", "Keyboard USB port not found; connect it with a data cable").into());
    }
    let exe = esptool_exe(esptool_dir);
    let marker = esptool_dir.join(format!("{}.ok", ESPTOOL_VERSION));
    let esptool = (exe.is_file() && marker.is_file()).then(|| exe.display().to_string());
    if esptool.is_none() {
        problems.push(tr("esptool 尚未下载，点「下载 esptool」后再刷写", "esptool not downloaded yet; click \"Download esptool\" first").into());
    }
    FlashPlan { parts, port, esptool, esptool_asset: esptool_asset().filename, problems }
}

// ———————————————————— 执行刷写 ————————————————————

fn run_esptool(et: &str, args: &[String], on_line: &mut dyn FnMut(&str)) -> Result<(bool, String)> {
    let mut cmd = Command::new(et);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let mut child = cmd.spawn().context(tr("启动 esptool 失败", "Failed to start esptool"))?;
    let mut err = child.stderr.take().ok_or_else(|| anyhow!("no stderr"))?;
    let err_t = std::thread::spawn(move || {
        let mut s = String::new();
        let _ = err.read_to_string(&mut s);
        s
    });
    let out = BufReader::new(child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?);
    let (mut line_buf, mut verified, mut last) = (Vec::new(), false, String::new());
    for b in out.bytes() {
        let Ok(b) = b else { break };
        if b == b'\r' || b == b'\n' {
            if !line_buf.is_empty() {
                let s = String::from_utf8_lossy(&line_buf).trim().to_string();
                line_buf.clear();
                if s.is_empty() { continue; }
                if s.contains("Hash of data verified") { verified = true; }
                on_line(&s);
                last = s;
            }
        } else {
            line_buf.push(b);
        }
    }
    let _ = child.wait();
    let stderr = err_t.join().unwrap_or_default();
    let tail = stderr.lines().rev().find(|l| !l.trim().is_empty()).map(str::to_string).unwrap_or(last);
    Ok((verified, tail))
}

fn pct(s: &str) -> Option<f32> {
    let end = s.rfind(" %)")?;
    let start = s[..end].rfind('(')? + 1;
    s[start..end].trim().parse().ok()
}

fn wait_port(timeout: Duration) -> Option<String> {
    let t = Instant::now();
    loop {
        if let Some(p) = find_port() { return Some(p); }
        if t.elapsed() >= timeout { return None; }
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// 这个串口是不是新固件的 TinyUSB CDC（复合设备：串口 + USB 麦克风）
fn is_otg_port(port: &str) -> bool {
    use tokio_serial::SerialPortType;
    tokio_serial::available_ports().ok().is_some_and(|ps| {
        ps.iter().any(|p| p.port_name == port && matches!(&p.port_type, SerialPortType::UsbPort(u) if u.vid == KEYBOARD_VID && u.pid == KEYBOARD_PID_OTG))
    })
}

/// 芯片 ROM 下载模式的串口（VID 303A / PID 1001）
fn find_rom_port() -> Option<String> {
    use tokio_serial::SerialPortType;
    tokio_serial::available_ports().ok()?.into_iter().find_map(|p| match &p.port_type {
        SerialPortType::UsbPort(u) if u.vid == KEYBOARD_VID && u.pid == KEYBOARD_PID_ROM => Some(p.port_name.clone()),
        _ => None,
    })
}

/// 新固件不响应 DTR/RTS 复位（电脑端程序打开串口时会误触发），只认「以 1200 波特打开串口」：
/// 键盘收到后重启进 ROM 下载模式，换成 PID 1001 的串口。返回可以交给 esptool 的串口名
fn download_port(port: &str) -> Result<String> {
    if !is_otg_port(port) {
        return Ok(port.to_string());
    }
    drop(tokio_serial::new(port, 1200).open());
    let t = Instant::now();
    while t.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(300));
        if let Some(p) = find_rom_port() {
            std::thread::sleep(Duration::from_millis(500));  // 等系统把串口准备好
            return Ok(p);
        }
    }
    bail!(tr("键盘没有进入下载模式，请按住 BOOT 再按一下 RESET 后重试", "The keyboard did not enter download mode; hold BOOT, press RESET, then retry"))
}

fn esptool_args(port: &str, baud: u32, after: &str, stub: bool, writes: &[(u32, String)]) -> Vec<String> {
    let before = "default_reset";
    let mut a: Vec<String> = vec![
        "--chip".into(), "esp32s3".into(),
        "--port".into(), port.into(),
        "--baud".into(), baud.to_string(),
        "--before".into(), before.into(),
        "--after".into(), after.into(),
    ];
    if !stub { a.push("--no-stub".into()); }
    a.extend(["write_flash", "-z", "--flash_size", FLASH_SIZE].map(String::from));
    for (off, path) in writes {
        a.push(format!("0x{off:x}"));
        a.push(path.clone());
    }
    a
}

fn pct_progress(done: u64, cur: f32, total: u64) -> f32 {
    ((done as f32 + cur) / total as f32 * 100.0).min(100.0)
}

pub fn run(plan: &FlashPlan, mode: FlashMode, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    if !plan.problems.is_empty() { bail!(plan.problems.join("; ")); }
    let et = plan.esptool.as_deref().ok_or_else(|| anyhow!("esptool"))?;
    let port = plan.port.as_deref().ok_or_else(|| anyhow!("port"))?;
    let total = plan.parts.iter().map(|p| p.size).sum::<u64>().max(1);
    match mode {
        FlashMode::Fast => fast(et, port, &plan.parts, total, emit),
        FlashMode::Safe => safe(et, &plan.parts, total, emit),
    }
}

fn fast(et: &str, port: &str, parts: &[Part], total: u64, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    let writes: Vec<(u32, String)> = parts.iter().map(|p| (p.offset, p.path.clone())).collect();
    let (mut idx, mut done) = (0usize, 0u64);
    let port = download_port(port)?;
    let (_, tail) = run_esptool(et, &esptool_args(&port, 921_600, "hard_reset", true, &writes), &mut |l| {
        if l.contains("Hash of data verified") && idx < parts.len() {
            done += parts[idx].size;
            idx += 1;
        }
        let cur = pct(l).map_or(0.0, |p| parts.get(idx).map_or(0.0, |x| x.size as f32 * p / 100.0));
        emit(Progress { percent: pct_progress(done, cur, total), line: l.into() });
    })?;
    if idx < parts.len() {
        bail!(t!("快速刷写失败：{tail}。USB 不稳时请改用稳妥模式", "Fast flash failed: {tail}. Use safe mode if the USB link is unstable"));
    }
    Ok(())
}

fn safe(et: &str, parts: &[Part], total: u64, emit: &mut dyn FnMut(Progress)) -> Result<()> {
    let dir = std::env::temp_dir().join("ctrlvibe-flash");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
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
            let port = match download_port(&port) {
                Ok(p) => p,
                Err(e) => {
                    why = e.to_string();
                    continue;
                }
            };
            let (v, tail) = run_esptool(et, &esptool_args(&port, 115_200, after, false, &[(*off, path.clone())]), &mut |l| {
                let cur = pct(l).map_or(0.0, |p| *size as f32 * p / 100.0);
                emit(Progress { percent: pct_progress(done, cur, total), line: format!("{label} {l}") });
            })?;
            if v { ok = true; break; }
            why = tail;
            emit(Progress { percent: pct_progress(done, 0.0, total), line: t!("{label} 第 {t} 次失败：{why}", "{label} try {t} failed: {why}") });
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
