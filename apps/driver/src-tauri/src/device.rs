//! 键盘连接管理：USB 优先，拔线自动切蓝牙，断线后自动重连。
//!
//! 线路上是 63 字节定长帧（参照 vico-deck 的 Vendor HID 报文）：`[命令码, 长度, 负载, XOR]`，
//! 超过 60 字节的消息自动分片并带 CRC32。
//! USB 优先走真实键盘的 USB 串口（VID 303A / PID 1001，每帧前加 2 字节大端长度），
//! 没有时回退到模拟器的本机端口；蓝牙目前只连模拟器。上层逻辑与传输无关。

use crate::engine::{Core, LinkHandle};
use crate::i18n::tr;
use crate::permissions::{self, PermId};
use ckp::frame::{self, Assembler, FRAME_BYTES};
use ckp::{HostMsg, Link};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

const PROBE_EVERY: Duration = Duration::from_millis(800);
const CONNECT_TIMEOUT: Duration = Duration::from_millis(400);
const PING_EVERY: Duration = Duration::from_secs(4);
/// 这么久没收到键盘任何报文就认为断了
const DEAD_AFTER: Duration = Duration::from_secs(12);

/// 键盘（ESP32-S3 原生 USB）的 VID/PID。
/// 0x1001 是芯片自带的 USB 串口/JTAG（旧固件、ROM 下载模式）；
/// 0x4301 是新固件的复合设备（CKP 串口 + USB 麦克风）。
const KEYBOARD_VID: u16 = 0x303A;
const KEYBOARD_PIDS: [u16; 2] = [0x1001, 0x4301];

/// 插着的键盘串口名（按 VID/PID 认）
pub fn usb_ports() -> Vec<String> {
    use tokio_serial::SerialPortType;
    let mut out: Vec<String> = tokio_serial::available_ports()
        .unwrap_or_default()
        .into_iter()
        .filter(|p| matches!(&p.port_type, SerialPortType::UsbPort(u) if u.vid == KEYBOARD_VID && KEYBOARD_PIDS.contains(&u.pid)))
        .map(|p| p.port_name)
        .collect();
    out.sort();
    out
}

/// 打开键盘的 USB 串口，返回 (串口名, 串口)。want 给了串口名就只开那一个；没插或被占用时返回 None
fn open_keyboard(want: Option<&str>) -> Option<(String, tokio_serial::SerialStream)> {
    use tokio_serial::{SerialPort, SerialPortBuilderExt};
    for name in usb_ports() {
        if want.map_or(false, |w| w != name) {
            continue;
        }
        let Ok(mut port) = tokio_serial::new(&name, 115_200).open_native_async() else { continue };
        // 部分驱动打开时 DTR/RTS 状态不确定；固定为 DTR 有效、RTS 无效，避免触发自动复位。
        let _ = port.write_data_terminal_ready(true);
        let _ = port.write_request_to_send(false);
        return Some((name, port));
    }
    None
}

/// 设备标识：usb:COM16、ble:<外设 id>、sim:usb、sim:ble
fn usb_key(port: &str) -> String {
    format!("usb:{port}")
}
const SIM_USB: &str = "sim:usb";
const SIM_BLE: &str = "sim:ble";

async fn connect(link: Link) -> Option<TcpStream> {
    match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(("127.0.0.1", link.port()))).await {
        Ok(Ok(s)) => {
            let _ = s.set_nodelay(true);
            Some(s)
        }
        _ => None,
    }
}

/// 真蓝牙扫描一次要几秒，隔这么久才试一次，免得一直占着探测循环
const BLE_RETRY: Duration = Duration::from_secs(6);

pub async fn run(core: Arc<Core>) {
    let mut last_ble: Option<Instant> = None;
    // 指定的设备连不上时只提示一次
    let mut warned: Option<String> = None;
    loop {
        // 刷固件期间不碰串口，等刷完再接着探测
        if core.flashing.load(Ordering::Relaxed) {
            tokio::select! {
                _ = tokio::time::sleep(PROBE_EVERY) => {}
                _ = core.wake.notified() => {}
            }
            continue;
        }
        let target = core.target.lock().unwrap().clone();
        match target.as_deref() {
            None => warned = None,
            Some(t) if core.current_key().as_deref() != Some(t) => match try_target(&core, t, &mut last_ble).await {
                Some(true) => warned = None,
                Some(false) if warned.as_deref() != Some(t) => {
                    warned = Some(t.to_string());
                    core.toast("warn", tr("连不上所选设备，先用其他可用的连接，稍后再试", "Can't reach the selected device; using another connection and retrying"));
                }
                _ => {}
            },
            _ => {}
        }
        // 没指定设备，或指定的设备暂时连不上：按老规则自动选，USB 优先
        if target.is_none() || core.current_link().is_none() {
            auto_connect(&core, &mut last_ble).await;
        }
        tokio::select! {
            _ = tokio::time::sleep(PROBE_EVERY) => {}
            _ = core.wake.notified() => {}
        }
    }
}

/// 连用户指定的设备。Some(true) 连上，Some(false) 连不上，None 这轮没试（蓝牙重试间隔没到）
async fn try_target(core: &Arc<Core>, key: &str, last_ble: &mut Option<Instant>) -> Option<bool> {
    if let Some(want) = key.strip_prefix("usb:") {
        let Some((name, port)) = open_keyboard(Some(want)) else { return Some(false) };
        core.disconnect();
        let (r, w) = tokio::io::split(port);
        start(core, Link::Usb, usb_key(&name), r, w);
    } else if key == SIM_USB || key == SIM_BLE {
        let link = if key == SIM_USB { Link::Usb } else { Link::Ble };
        let Some(s) = connect(link).await else { return Some(false) };
        core.disconnect();
        let (r, w) = s.into_split();
        start(core, link, key.to_string(), r, w);
    } else if let Some(id) = key.strip_prefix("ble:") {
        if !permissions::check(PermId::Bluetooth).usable() {
            return Some(false);
        }
        if last_ble.map_or(false, |t| t.elapsed() < BLE_RETRY) {
            return None;
        }
        let got = crate::ble::connect(Some(id)).await;
        *last_ble = Some(Instant::now());
        let Some((pid, s)) = got else { return Some(false) };
        // 扫描期间用户可能又换了目标，丢掉这条连接
        if core.target.lock().unwrap().as_deref() != Some(key) {
            return None;
        }
        core.disconnect();
        let (r, w) = tokio::io::split(s);
        start(core, Link::Ble, format!("ble:{pid}"), r, w);
    } else {
        return Some(false);
    }
    Some(true)
}

/// 自动选：插着 USB 就用 USB；正在用蓝牙时也一直探测 USB，插上线立刻切过去
async fn auto_connect(core: &Arc<Core>, last_ble: &mut Option<Instant>) {
    let current = core.current_link();
    if current != Some(Link::Usb) {
        // 真实键盘的串口优先，其次是模拟器的本机端口
        if let Some((name, port)) = open_keyboard(None) {
            if current.is_some() {
                core.disconnect();
            }
            let (r, w) = tokio::io::split(port);
            start(core, Link::Usb, usb_key(&name), r, w);
        } else if let Some(stream) = connect(Link::Usb).await {
            if current.is_some() {
                core.disconnect();
            }
            let (r, w) = stream.into_split();
            start(core, Link::Usb, SIM_USB.into(), r, w);
        }
    }
    if core.current_link().is_none() && permissions::check(PermId::Bluetooth).usable() {
        // 先试模拟器的本机端口（开发用，毫秒级），再扫真正的蓝牙键盘
        if let Some(stream) = connect(Link::Ble).await {
            let (r, w) = stream.into_split();
            start(core, Link::Ble, SIM_BLE.into(), r, w);
        } else if last_ble.map_or(true, |t| t.elapsed() >= BLE_RETRY) {
            let got = crate::ble::connect(None).await;
            *last_ble = Some(Instant::now());
            // 扫描期间可能已经插上了 USB，那就丢掉蓝牙连接
            if let Some((pid, stream)) = got {
                if core.current_link().is_none() {
                    let (r, w) = tokio::io::split(stream);
                    start(core, Link::Ble, format!("ble:{pid}"), r, w);
                }
            }
        }
    }
}

fn start<R, W>(core: &Arc<Core>, link: Link, key: String, read: R, mut write: W)
where
    R: AsyncRead + Send + Unpin + 'static,
    W: AsyncWrite + Send + Unpin + 'static,
{
    let id = core.conn_ids.fetch_add(1, Ordering::Relaxed);
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let last_rx = Arc::new(AtomicU64::new(0));
    let born = Instant::now();

    let writer = {
        let core = core.clone();
        let last_rx = last_rx.clone();
        tauri::async_runtime::spawn(async move {
            let mut ping = tokio::time::interval(PING_EVERY);
            ping.tick().await;
            loop {
                tokio::select! {
                    frame_bytes = rx.recv() => {
                        let Some(f) = frame_bytes else { break };
                        if write_frame(&mut write, &f).await.is_err() { break; }
                    }
                    _ = ping.tick() => {
                        let quiet = born.elapsed().as_millis() as u64 - last_rx.load(Ordering::Relaxed);
                        if quiet > DEAD_AFTER.as_millis() as u64 { break; }
                        let f = frame::encode_one(&HostMsg::Ping { seq: core.next_seq() });
                        if write_frame(&mut write, &f).await.is_err() { break; }
                    }
                }
            }
            let _ = write.shutdown().await;
            core.link_down(id);
        })
    };

    let reader = {
        let core = core.clone();
        tauri::async_runtime::spawn(async move {
            // 键盘复位时会往串口吐启动日志等杂字节：逐字节找帧头 00 3F 重新对齐，不因杂字节断开。
            // 对错位读到的假帧由 XOR 校验丢掉。
            let mut read = tokio::io::BufReader::new(read);
            let mut asm = Assembler::default();
            let mut prev: Option<u8> = None;
            loop {
                let mut b = [0u8; 1];
                if read.read_exact(&mut b).await.is_err() {
                    break;
                }
                let header = prev == Some(0) && b[0] as usize == FRAME_BYTES;
                prev = Some(b[0]);
                if !header {
                    continue;
                }
                prev = None;
                let mut buf = vec![0u8; FRAME_BYTES];
                if read.read_exact(&mut buf).await.is_err() {
                    break;
                }
                last_rx.store(born.elapsed().as_millis() as u64, Ordering::Relaxed);
                // 键盘麦克风的音频块是二进制，不走 JSON
                if let Some(pcm) = frame::audio_payload(&buf) {
                    core.on_audio(pcm);
                    continue;
                }
                if let Some(msg) = frame::decode_device(&mut asm, &buf) {
                    core.on_device(link, msg);
                }
            }
            core.link_down(id);
        })
    };

    core.link_up(LinkHandle { link, key, id, tx, tasks: vec![writer, reader] });
}

/// 一帧前面加 2 字节长度，再写出去
async fn write_frame<W: AsyncWriteExt + Unpin>(w: &mut W, f: &[u8]) -> std::io::Result<()> {
    let mut buf = (f.len() as u16).to_be_bytes().to_vec();
    buf.extend_from_slice(f);
    w.write_all(&buf).await
}

/// 设备列表里的一项
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DeviceEntry {
    pub key: String,
    pub link: Link,
    pub name: String,
    /// 串口名、蓝牙外设 id 之类的补充信息
    pub detail: String,
    pub connected: bool,
}

/// 识别到的键盘：插着的 USB 串口，scan_ble 时再扫一遍蓝牙（约 3 秒）。当前连着的设备一定在列表里
pub async fn list(core: &Arc<Core>, scan_ble: bool) -> Vec<DeviceEntry> {
    let current = core.current_key();
    let model = core.st.lock().unwrap().device.as_ref().map(|d| d.model.clone());
    let is_cur = |key: &str| current.as_deref() == Some(key);
    let name_for = |key: &str, fallback: &str| if is_cur(key) { model.clone().unwrap_or_else(|| fallback.into()) } else { fallback.into() };
    let mut out = Vec::new();
    for port in usb_ports() {
        let key = usb_key(&port);
        out.push(DeviceEntry { name: name_for(&key, "9-Keyboard"), connected: is_cur(&key), key, link: Link::Usb, detail: port });
    }
    if scan_ble && permissions::check(PermId::Bluetooth).usable() {
        for (id, name) in crate::ble::scan().await {
            let key = format!("ble:{id}");
            if out.iter().any(|d| d.key == key) {
                continue;
            }
            out.push(DeviceEntry { name: name_for(&key, &name), connected: is_cur(&key), key, link: Link::Ble, detail: id });
        }
    }
    // 模拟器、已连上后不再广播的蓝牙键盘：扫不到也要列出当前这台
    if let Some(k) = current.as_deref() {
        if !out.iter().any(|d| d.key == k) {
            let (link, detail) = if k == SIM_USB {
                (Link::Usb, tr("模拟器", "Simulator").to_string())
            } else if k == SIM_BLE {
                (Link::Ble, tr("模拟器", "Simulator").to_string())
            } else if let Some(id) = k.strip_prefix("ble:") {
                (Link::Ble, id.to_string())
            } else {
                (Link::Usb, k.trim_start_matches("usb:").to_string())
            };
            out.push(DeviceEntry { key: k.to_string(), link, name: model.clone().unwrap_or_else(|| "9-Keyboard".into()), detail, connected: true });
        }
    }
    out
}
