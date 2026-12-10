//! CtrlVibe K9 硬件模拟器的「固件」部分。
//!
//! 真实键盘有两条物理链路：USB（HID）和蓝牙（BLE GATT）。模拟器把它们换成本机的两个 TCP 端口：
//! 插着 USB 线时在 USB 端口等待电脑连接，蓝牙开着时在蓝牙端口等待连接。拔线就是关掉 USB 端口，
//! 驱动那边看到 USB 断开后会改连蓝牙端口，和真实硬件「拔线自动切蓝牙」的行为一致。
//!
//! 固件只做三件事：上报输入事件和电量、把电脑下发的屏幕和灯效交给界面显示、把同步来的配置存起来。

use ckp::{Battery, DeviceMsg, DeviceProfile, HostMsg, Link, PROTO_VERSION};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, Manager, State};
use ckp::frame::{self, Assembler, FRAME_BYTES};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

const MODEL: &str = "CtrlVibe K9";
const FW: &str = "1.4.2";
const HW: &str = "rev.C";

#[derive(Default)]
struct LinkSlot {
    enabled: bool,
    task: Option<JoinHandle<()>>,
    tx: Option<mpsc::UnboundedSender<Vec<u8>>>,
    host: Option<String>,
    conn_id: u64,
    error: Option<String>,
}

/// 键盘断电也会保留的存储（模拟 Flash）
#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
struct Storage {
    device_id: String,
    config_rev: u32,
    profile: Option<DeviceProfile>,
}

struct Sim {
    usb: LinkSlot,
    ble: LinkSlot,
    battery: Battery,
    switch_pos: u8,
    drain: bool,
    storage: Storage,
    /// 电脑发来的自定义图标（编号, base64）；断电即失，和真键盘的 RAM 缓存一致
    icon: Option<(u32, String)>,
    store_path: Option<PathBuf>,
    next_conn: u64,
}

impl Sim {
    fn slot(&mut self, link: Link) -> &mut LinkSlot {
        match link {
            Link::Usb => &mut self.usb,
            Link::Ble => &mut self.ble,
        }
    }
    /// 正在使用的链路：USB 优先
    fn active(&self) -> Option<Link> {
        if self.usb.tx.is_some() {
            Some(Link::Usb)
        } else if self.ble.tx.is_some() {
            Some(Link::Ble)
        } else {
            None
        }
    }
    fn persist(&self) {
        if let Some(path) = &self.store_path {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            if let Ok(text) = serde_json::to_string_pretty(&self.storage) {
                let _ = std::fs::write(path, text);
            }
        }
    }
}

type Shared = Arc<Mutex<Sim>>;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LinkView {
    enabled: bool,
    connected: bool,
    host: Option<String>,
    error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    usb: LinkView,
    ble: LinkView,
    active: Option<Link>,
    battery: Battery,
    switch_pos: u8,
    drain: bool,
    device_id: String,
    model: &'static str,
    fw: &'static str,
    hw: &'static str,
    config_rev: u32,
    profile: Option<DeviceProfile>,
}

fn snapshot(sim: &Sim) -> Snapshot {
    let view = |s: &LinkSlot| LinkView {
        enabled: s.enabled,
        connected: s.tx.is_some(),
        host: s.host.clone(),
        error: s.error.clone(),
    };
    Snapshot {
        usb: view(&sim.usb),
        ble: view(&sim.ble),
        active: sim.active(),
        battery: sim.battery,
        switch_pos: sim.switch_pos,
        drain: sim.drain,
        device_id: sim.storage.device_id.clone(),
        model: MODEL,
        fw: FW,
        hw: HW,
        config_rev: sim.storage.config_rev,
        profile: sim.storage.profile.clone(),
    }
}

fn emit_state(app: &AppHandle, shared: &Shared) {
    let snap = snapshot(&shared.lock().unwrap());
    let _ = app.emit("sim://state", snap);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LogLine {
    dir: &'static str,
    link: Link,
    line: String,
}

fn log(app: &AppHandle, dir: &'static str, link: Link, line: &str) {
    let _ = app.emit("sim://log", LogLine { dir, link, line: line.trim_end().to_string() });
}

/// 帧内容的可读摘要：命令码 + 负载预览
fn frame_summary(f: &[u8]) -> String {
    let cmd = f.first().copied().unwrap_or(0);
    let len = f.get(1).copied().unwrap_or(0) as usize;
    let body = f.get(2..2 + len).unwrap_or(&[]);
    let text = String::from_utf8_lossy(body);
    if cmd == frame::FRAG {
        format!("FRAG {text}")
    } else {
        format!("0x{cmd:02X} {text}")
    }
}

/// 往指定链路发一条报文
fn send_on(app: &AppHandle, shared: &Shared, link: Link, msg: &DeviceMsg) -> bool {
    let frames = frame::encode(msg);
    let tx = shared.lock().unwrap().slot(link).tx.clone();
    match tx {
        Some(tx) => {
            let mut ok = true;
            for f in frames {
                log(app, "out", link, &frame_summary(&f));
                ok &= tx.send(f).is_ok();
            }
            ok
        }
        None => false,
    }
}

/// 输入事件走当前正在用的链路
fn send_active(app: &AppHandle, shared: &Shared, msg: &DeviceMsg) -> bool {
    let active = shared.lock().unwrap().active();
    match active {
        Some(link) => send_on(app, shared, link, msg),
        None => false,
    }
}

fn hello(sim: &Sim, link: Link) -> DeviceMsg {
    DeviceMsg::Hello {
        proto: PROTO_VERSION,
        device_id: sim.storage.device_id.clone(),
        model: MODEL.into(),
        fw: FW.into(),
        hw: HW.into(),
        link,
        battery: sim.battery,
        switch_pos: sim.switch_pos,
        config_rev: sim.storage.config_rev,
    }
}

async fn run_link(app: AppHandle, shared: Shared, link: Link) {
    let listener = match TcpListener::bind(("127.0.0.1", link.port())).await {
        Ok(l) => l,
        Err(e) => {
            shared.lock().unwrap().slot(link).error = Some(format!("端口 {} 被占用：{e}", link.port()));
            emit_state(&app, &shared);
            return;
        }
    };
    shared.lock().unwrap().slot(link).error = None;
    emit_state(&app, &shared);
    loop {
        let Ok((stream, _peer)) = listener.accept().await else { continue };
        // 一条链路同时只服务一台电脑
        serve(&app, &shared, link, stream).await;
    }
}

async fn serve(app: &AppHandle, shared: &Shared, link: Link, stream: TcpStream) {
    let _ = stream.set_nodelay(true);
    let (read, mut write) = stream.into_split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let conn_id = {
        let mut sim = shared.lock().unwrap();
        sim.next_conn += 1;
        let id = sim.next_conn;
        let slot = sim.slot(link);
        slot.tx = Some(tx);
        slot.host = None;
        slot.conn_id = id;
        id
    };
    let first = hello(&shared.lock().unwrap(), link);
    send_on(app, shared, link, &first);
    emit_state(app, shared);

    let mut reader = read;
    let mut asm = Assembler::default();
    let mut frame_buf = vec![0u8; FRAME_BYTES];
    loop {
        tokio::select! {
            out = rx.recv() => {
                let Some(f) = out else { break };
                let mut buf = (f.len() as u16).to_be_bytes().to_vec();
                buf.extend_from_slice(&f);
                if write.write_all(&buf).await.is_err() { break; }
            }
            n = reader.read_exact(&mut frame_buf) => {
                match n {
                    Err(_) => break,
                    Ok(_) => {
                        log(app, "in", link, &frame_summary(&frame_buf));
                        if let Some(msg) = frame::decode_host(&mut asm, &frame_buf) {
                            on_host(app, shared, link, msg);
                        }
                    }
                }
            }
        }
    }
    {
        let mut sim = shared.lock().unwrap();
        let slot = sim.slot(link);
        if slot.conn_id == conn_id {
            slot.tx = None;
            slot.host = None;
        }
    }
    emit_state(app, shared);
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Delivered<T: Serialize + Clone> {
    link: Link,
    payload: T,
}

fn on_host(app: &AppHandle, shared: &Shared, link: Link, msg: HostMsg) {
    match msg {
        HostMsg::Hello { host, .. } => {
            shared.lock().unwrap().slot(link).host = Some(host);
            emit_state(app, shared);
        }
        HostMsg::Screen { seq, mut frame } => {
            if frame.mid.icon_id != 0 {
                if let Some((id, data)) = &shared.lock().unwrap().icon {
                    if *id == frame.mid.icon_id {
                        frame.mid.icon = data.clone();
                    }
                }
            }
            let _ = app.emit("sim://screen", Delivered { link, payload: frame });
            send_on(app, shared, link, &DeviceMsg::Ack { seq, ok: true, error: None });
        }
        HostMsg::Light { seq, light } => {
            let _ = app.emit("sim://light", Delivered { link, payload: light });
            send_on(app, shared, link, &DeviceMsg::Ack { seq, ok: true, error: None });
        }
        HostMsg::Config { seq, rev, profile } => {
            {
                let mut sim = shared.lock().unwrap();
                sim.storage.config_rev = rev;
                sim.storage.profile = Some(profile);
                sim.persist();
            }
            send_on(app, shared, link, &DeviceMsg::Ack { seq, ok: true, error: None });
            emit_state(app, shared);
        }
        HostMsg::Icon { seq, id, data, .. } => {
            shared.lock().unwrap().icon = Some((id, data));
            send_on(app, shared, link, &DeviceMsg::Ack { seq, ok: true, error: None });
        }
        HostMsg::Ping { seq } => {
            send_on(app, shared, link, &DeviceMsg::Pong { seq });
        }
    }
}

fn set_link(app: &AppHandle, shared: &Shared, link: Link, enabled: bool) {
    {
        let mut sim = shared.lock().unwrap();
        let slot = sim.slot(link);
        if slot.enabled == enabled {
            return;
        }
        slot.enabled = enabled;
        if let Some(task) = slot.task.take() {
            task.abort();
        }
        slot.tx = None;
        slot.host = None;
        slot.error = None;
        if link == Link::Usb {
            sim.battery.charging = enabled;
        }
    }
    if enabled {
        let task = tauri::async_runtime::spawn(run_link(app.clone(), shared.clone(), link));
        shared.lock().unwrap().slot(link).task = Some(task);
    }
    let battery = shared.lock().unwrap().battery;
    send_active(app, shared, &DeviceMsg::Battery { level: battery.level, charging: battery.charging });
    emit_state(app, shared);
}

/// 电量：插线充电，不插线且开了「模拟耗电」时慢慢掉电。电量到 0 时蓝牙关闭（键盘关机）
async fn battery_loop(app: AppHandle, shared: Shared) {
    let mut tick = tokio::time::interval(Duration::from_secs(3));
    loop {
        tick.tick().await;
        let (changed, dead) = {
            let mut sim = shared.lock().unwrap();
            let before = sim.battery;
            if sim.usb.enabled {
                sim.battery.charging = sim.battery.level < 100;
                sim.battery.level = (sim.battery.level + 1).min(100);
            } else {
                sim.battery.charging = false;
                if sim.drain {
                    sim.battery.level = sim.battery.level.saturating_sub(1);
                }
            }
            let dead = sim.battery.level == 0 && !sim.usb.enabled && sim.ble.enabled;
            (before != sim.battery, dead)
        };
        if dead {
            set_link(&app, &shared, Link::Ble, false);
        }
        if changed {
            let b = shared.lock().unwrap().battery;
            send_active(&app, &shared, &DeviceMsg::Battery { level: b.level, charging: b.charging });
            emit_state(&app, &shared);
        }
    }
}

#[tauri::command]
fn sim_state(shared: State<Shared>) -> Snapshot {
    snapshot(&shared.lock().unwrap())
}

#[tauri::command]
fn sim_set_link(app: AppHandle, shared: State<Shared>, link: Link, enabled: bool) {
    set_link(&app, &shared, link, enabled);
}

/// 界面上的输入事件。只接受键盘真能产生的几种
#[tauri::command]
fn sim_input(app: AppHandle, shared: State<Shared>, event: DeviceMsg) -> Result<bool, String> {
    match &event {
        DeviceMsg::Key { id, .. } if (*id as usize) < ckp::KEY_COUNT => {}
        DeviceMsg::Record { .. } | DeviceMsg::Knob { .. } | DeviceMsg::KnobPress { .. } => {}
        DeviceMsg::Switch { pos } if (*pos as usize) < ckp::SWITCH_POSITIONS => {
            shared.lock().unwrap().switch_pos = *pos;
            emit_state(&app, &shared);
        }
        _ => return Err("键盘不会产生这种事件".into()),
    }
    Ok(send_active(&app, &shared, &event))
}

#[tauri::command]
fn sim_set_battery(app: AppHandle, shared: State<Shared>, level: u8) {
    let b = {
        let mut sim = shared.lock().unwrap();
        sim.battery.level = level.min(100);
        sim.battery
    };
    send_active(&app, &shared, &DeviceMsg::Battery { level: b.level, charging: b.charging });
    emit_state(&app, &shared);
}

#[tauri::command]
fn sim_set_drain(app: AppHandle, shared: State<Shared>, drain: bool) {
    shared.lock().unwrap().drain = drain;
    emit_state(&app, &shared);
}

/// 恢复出厂：清掉同步来的配置
#[tauri::command]
fn sim_factory_reset(app: AppHandle, shared: State<Shared>) {
    {
        let mut sim = shared.lock().unwrap();
        sim.storage.config_rev = 0;
        sim.storage.profile = None;
        sim.persist();
    }
    emit_state(&app, &shared);
}

fn new_device_id() -> String {
    let n = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0);
    format!("CV-K9-{:06X}", (n ^ (n >> 24)) & 0xFF_FFFF)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared: Shared = Arc::new(Mutex::new(Sim {
        usb: LinkSlot::default(),
        ble: LinkSlot::default(),
        battery: Battery { level: 76, charging: false },
        switch_pos: 1,
        drain: false,
        storage: Storage::default(),
        icon: None,
        store_path: None,
        next_conn: 0,
    }));
    tauri::Builder::default()
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![
            sim_state,
            sim_set_link,
            sim_input,
            sim_set_battery,
            sim_set_drain,
            sim_factory_reset
        ])
        .setup(move |app| {
            let path = app.path().app_data_dir().ok().map(|d| d.join("device_storage.json"));
            {
                let mut sim = shared.lock().unwrap();
                let stored = path
                    .as_ref()
                    .and_then(|p| std::fs::read_to_string(p).ok())
                    .and_then(|t| serde_json::from_str::<Storage>(&t).ok());
                sim.storage = stored.unwrap_or_default();
                if sim.storage.device_id.is_empty() {
                    sim.storage.device_id = new_device_id();
                }
                sim.store_path = path;
                sim.persist();
            }
            let handle = app.handle().clone();
            // 开机：USB 线插着，蓝牙也开着
            set_link(&handle, &shared, Link::Usb, true);
            set_link(&handle, &shared, Link::Ble, true);
            tauri::async_runtime::spawn(battery_loop(handle, shared.clone()));
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("模拟器启动失败");
}
