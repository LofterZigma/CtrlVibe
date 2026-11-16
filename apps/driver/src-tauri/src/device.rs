//! 键盘连接管理：USB 优先，拔线自动切蓝牙，断线后自动重连。
//!
//! 线路上是 63 字节定长帧（参照 vico-deck 的 Vendor HID 报文）：`[命令码, 长度, 负载, XOR]`，
//! 超过 60 字节的消息自动分片并带 CRC32。当前实现连接模拟器（本机 USB/蓝牙两个端口）；
//! 接真实硬件时把 [`connect`] 换成 HID / BLE GATT 的实现即可，上层逻辑不变。

use crate::engine::{Core, LinkHandle};
use crate::permissions::{self, PermId};
use ckp::frame::{self, Assembler, FRAME_BYTES};
use ckp::{HostMsg, Link};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

const PROBE_EVERY: Duration = Duration::from_millis(800);
const CONNECT_TIMEOUT: Duration = Duration::from_millis(400);
const PING_EVERY: Duration = Duration::from_secs(4);
/// 这么久没收到键盘任何报文就认为断了
const DEAD_AFTER: Duration = Duration::from_secs(12);

async fn connect(link: Link) -> Option<TcpStream> {
    match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(("127.0.0.1", link.port()))).await {
        Ok(Ok(s)) => {
            let _ = s.set_nodelay(true);
            Some(s)
        }
        _ => None,
    }
}

pub async fn run(core: Arc<Core>) {
    loop {
        let current = core.current_link();
        // 插着 USB 就用 USB；正在用蓝牙时也一直探测 USB，插上线立刻切过去
        if current != Some(Link::Usb) {
            if let Some(stream) = connect(Link::Usb).await {
                if current.is_some() {
                    core.disconnect();
                }
                start(&core, Link::Usb, stream);
            }
        }
        if core.current_link().is_none() && permissions::check(PermId::Bluetooth).usable() {
            if let Some(stream) = connect(Link::Ble).await {
                start(&core, Link::Ble, stream);
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(PROBE_EVERY) => {}
            _ = core.wake.notified() => {}
        }
    }
}

fn start(core: &Arc<Core>, link: Link, stream: TcpStream) {
    let id = core.conn_ids.fetch_add(1, Ordering::Relaxed);
    let (read, mut write) = stream.into_split();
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
            let mut read = read;
            let mut asm = Assembler::default();
            let mut len = [0u8; 2];
            loop {
                if read.read_exact(&mut len).await.is_err() {
                    break;
                }
                let n = u16::from_be_bytes(len) as usize;
                if n != FRAME_BYTES {
                    break;
                }
                let mut buf = vec![0u8; n];
                if read.read_exact(&mut buf).await.is_err() {
                    break;
                }
                last_rx.store(born.elapsed().as_millis() as u64, Ordering::Relaxed);
                if let Some(msg) = frame::decode_device(&mut asm, &buf) {
                    core.on_device(link, msg);
                }
            }
            core.link_down(id);
        })
    };

    core.link_up(LinkHandle { link, id, tx, tasks: vec![writer, reader] });
}

/// 一帧前面加 2 字节长度，再写出去
async fn write_frame<W: AsyncWriteExt + Unpin>(w: &mut W, f: &[u8]) -> std::io::Result<()> {
    let mut buf = (f.len() as u16).to_be_bytes().to_vec();
    buf.extend_from_slice(f);
    w.write_all(&buf).await
}
