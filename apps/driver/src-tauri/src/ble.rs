//! 蓝牙（BLE GATT）通道：连接键盘上的 CtrlVibe 服务，把两个特征值包装成一条字节流。
//!
//! 字节流格式和 USB 串口完全一样（每帧 2 字节长度头 + 63 字节），所以上层 `device::start`
//! 不用区分走的是串口还是蓝牙。写入特征（电脑→键盘）按块写，通知特征（键盘→电脑）收到什么就喂回流里。

use btleplug::api::{Central, CharPropFlags, Manager as _, Peripheral as _, ScanFilter, WriteType};
use btleplug::platform::{Adapter, Manager, Peripheral};
use futures::StreamExt;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream};
use uuid::Uuid;

/// 键盘固件里的 CKP 服务与特征（需与 ckp_link.cpp 保持一致）
const SERVICE: Uuid = Uuid::from_u128(0xc7b1a000_3f2e_4c1a_9d52_9b6a0e4f1000);
const RX_CHAR: Uuid = Uuid::from_u128(0xc7b1a001_3f2e_4c1a_9d52_9b6a0e4f1000);
const TX_CHAR: Uuid = Uuid::from_u128(0xc7b1a002_3f2e_4c1a_9d52_9b6a0e4f1000);
const DEVICE_NAME: &str = "9-Keyboard";
const SCAN_TIME: Duration = Duration::from_secs(4);
/// 默认每次写 180 字节（MTU 247 时的安全值）；写失败就退到 20 字节
const BIG_CHUNK: usize = 180;
const SMALL_CHUNK: usize = 20;

fn log(msg: &str) {
    use std::io::Write;
    let path = std::env::temp_dir().join("ctrlvibe-ble.log");
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let _ = writeln!(f, "[{secs}] {msg}");
    }
}

async fn adapter() -> Option<Adapter> {
    let manager = match Manager::new().await {
        Ok(m) => m,
        Err(e) => {
            log(&format!("manager: {e}"));
            return None;
        }
    };
    let adapters = match manager.adapters().await {
        Ok(a) => a,
        Err(e) => {
            log(&format!("adapters: {e}"));
            return None;
        }
    };
    log(&format!("adapters found: {}", adapters.len()));
    adapters.into_iter().next()
}

/// 在扫描结果里找键盘：广播里带 CKP 服务，或者名字是 9-Keyboard
/// want 给了外设 id 就只认那一台
async fn find(adapter: &Adapter, want: Option<&str>) -> Option<Peripheral> {
    let deadline = tokio::time::Instant::now() + SCAN_TIME;
    let mut pass = 0;
    loop {
        pass += 1;
        match adapter.peripherals().await {
            Ok(list) => {
                log(&format!("scan pass {pass}: {} peripherals", list.len()));
                for p in list {
                    let props = p.properties().await.ok().flatten();
                    let connected = p.is_connected().await.unwrap_or(false);
                    match props {
                        Some(props) => {
                            let svcs: Vec<String> =
                                props.services.iter().map(|u| u.to_string()).collect();
                            log(&format!(
                                "  {} name={:?} connected={connected} services=[{}]",
                                p.id(),
                                props.local_name,
                                svcs.join(",")
                            ));
                            let hit = match want {
                                Some(id) => p.id().to_string() == id,
                                None => props.services.contains(&SERVICE) || props.local_name.as_deref() == Some(DEVICE_NAME),
                            };
                            if hit {
                                log("  -> matched");
                                return Some(p);
                            }
                        }
                        None => log(&format!("  {} no properties connected={connected}", p.id())),
                    }
                }
            }
            Err(e) => log(&format!("peripherals: {e}")),
        }
        if tokio::time::Instant::now() >= deadline {
            log("scan timed out, no match");
            return None;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}

/// 扫描附近的键盘，返回 (外设 id, 名字)
pub async fn scan() -> Vec<(String, String)> {
    let Some(adapter) = adapter().await else { return Vec::new() };
    if adapter.start_scan(ScanFilter::default()).await.is_err() {
        return Vec::new();
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    let mut out = Vec::new();
    if let Ok(list) = adapter.peripherals().await {
        for p in list {
            let Some(props) = p.properties().await.ok().flatten() else { continue };
            if props.services.contains(&SERVICE) || props.local_name.as_deref() == Some(DEVICE_NAME) {
                out.push((p.id().to_string(), props.local_name.unwrap_or_else(|| DEVICE_NAME.into())));
            }
        }
    }
    let _ = adapter.stop_scan().await;
    out
}

/// 找到键盘并连上，返回 (外设 id, 字节流)。want 给了外设 id 就只连那一台。
/// 没找到、没开蓝牙、键盘固件没有 CKP 服务都返回 None。
pub async fn connect(want: Option<&str>) -> Option<(String, DuplexStream)> {
    let Some(adapter) = adapter().await else {
        log("no adapter");
        return None;
    };
    if adapter.start_scan(ScanFilter::default()).await.is_err() {
        log("start_scan failed");
        return None;
    }
    let found = find(&adapter, want).await;
    let _ = adapter.stop_scan().await;
    let Some(p) = found else {
        log("not found");
        return None;
    };

    if !p.is_connected().await.unwrap_or(false) {
        match tokio::time::timeout(Duration::from_secs(8), p.connect()).await {
            Ok(Ok(())) => log("connected"),
            Ok(Err(e)) => {
                log(&format!("connect failed: {e}"));
                return None;
            }
            Err(_) => {
                log("connect timed out");
                return None;
            }
        }
    } else {
        log("already connected");
    }
    match p.discover_services().await {
        Ok(()) => {}
        Err(e) => {
            log(&format!("discover_services failed: {e}"));
            return None;
        }
    }
    let chars = p.characteristics();
    for c in &chars {
        log(&format!("char {} props={:?}", c.uuid, c.properties));
    }
    let rx = match chars.iter().find(|c| c.uuid == RX_CHAR) {
        Some(c) => c.clone(),
        None => {
            log("RX characteristic missing");
            return None;
        }
    };
    let tx = match chars
        .iter()
        .find(|c| c.uuid == TX_CHAR && c.properties.contains(CharPropFlags::NOTIFY))
    {
        Some(c) => c.clone(),
        None => {
            log("TX characteristic missing");
            return None;
        }
    };
    let mut notes = match p.notifications().await {
        Ok(n) => n,
        Err(e) => {
            log(&format!("notifications failed: {e}"));
            return None;
        }
    };
    if let Err(e) = p.subscribe(&tx).await {
        log(&format!("subscribe failed: {e}"));
        return None;
    }
    log("BLE link up");
    let pid = p.id().to_string();

    let (ours, theirs) = tokio::io::duplex(16 * 1024);
    let (mut from_app, mut to_app) = tokio::io::split(theirs);

    // 键盘 → 应用
    let p_up = p.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(n) = notes.next().await {
            if n.uuid == TX_CHAR && to_app.write_all(&n.value).await.is_err() {
                break;
            }
        }
        // 通知流结束 = 连接断了；关掉写端，上层读到 EOF 后会清理
        let _ = to_app.shutdown().await;
        let _ = p_up.disconnect().await;
    });

    // 应用 → 键盘
    tauri::async_runtime::spawn(async move {
        let mut chunk = BIG_CHUNK;
        let mut buf = vec![0u8; 512];
        loop {
            let n = match from_app.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            let mut off = 0;
            let mut failed = false;
            while off < n {
                let end = (off + chunk).min(n);
                if p.write(&rx, &buf[off..end], WriteType::WithoutResponse).await.is_err() {
                    if chunk > SMALL_CHUNK {
                        chunk = SMALL_CHUNK;
                        continue;
                    }
                    failed = true;
                    break;
                }
                off = end;
            }
            if failed {
                break;
            }
        }
        let _ = p.disconnect().await;
    });

    Some((pid, ours))
}
