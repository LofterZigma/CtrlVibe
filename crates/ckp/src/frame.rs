//! 传输层：定长二进制帧（参照 vico-deck 的 Vendor HID 报文）。
//!
//! 每帧 63 字节：`[命令码, 长度, 负载(60), 异或校验]`，校验是前 62 字节的异或。
//! 一条消息的负载超过 60 字节时自动分片：命令码 `0xE0`，负载
//! `[原命令码, 序号, 片号, 总片数, CRC32(4, 小端), 数据...]`，收齐后校验 CRC32。
//!
//! 消息内容仍是 serde JSON，功能模型不用动，只是线路上的字节换成了这套帧。

use crate::{DeviceMsg, HostMsg};
use serde::{de::DeserializeOwned, Serialize};

pub const FRAME_BYTES: usize = 63;
pub const MAX_PAYLOAD: usize = 60;
/// 分片帧的命令码
pub const FRAG: u8 = 0xE0;
/// 键盘上报的音频块：负载是 16 位小端采样，16 kHz 单声道
pub const AUDIO: u8 = 0x0A;
pub const AUDIO_RATE: u32 = 16_000;

/// 校验通过的音频帧返回采样字节，其他帧返回 None
pub fn audio_payload(frame: &[u8]) -> Option<&[u8]> {
    if frame.len() != FRAME_BYTES || frame[0] != AUDIO || frame[FRAME_BYTES - 1] != xor(frame) {
        return None;
    }
    let n = (frame[1] as usize).min(MAX_PAYLOAD);
    Some(&frame[2..2 + n - n % 2])
}
/// 分片头：原命令码 + 序号 + 片号 + 总片数 + CRC32
const FRAG_HEADER: usize = 8;
const FRAG_DATA: usize = MAX_PAYLOAD - FRAG_HEADER;

pub fn xor(bytes: &[u8]) -> u8 {
    bytes[..FRAME_BYTES - 1].iter().fold(0u8, |a, b| a ^ b)
}

/// 一条消息的命令码
pub trait Coded {
    fn command(&self) -> u8;
}

impl Coded for DeviceMsg {
    fn command(&self) -> u8 {
        match self {
            DeviceMsg::Hello { .. } => 0x01,
            DeviceMsg::Key { .. } => 0x02,
            DeviceMsg::Record { .. } => 0x03,
            DeviceMsg::Knob { .. } => 0x04,
            DeviceMsg::KnobPress { .. } => 0x05,
            DeviceMsg::Switch { .. } => 0x06,
            DeviceMsg::Battery { .. } => 0x07,
            DeviceMsg::Ack { .. } => 0x08,
            DeviceMsg::Pong { .. } => 0x09,
        }
    }
}

impl Coded for HostMsg {
    fn command(&self) -> u8 {
        match self {
            HostMsg::Hello { .. } => 0x40,
            HostMsg::Screen { .. } => 0x41,
            HostMsg::Light { .. } => 0x42,
            HostMsg::Config { .. } => 0x43,
            HostMsg::Ping { .. } => 0x44,
            HostMsg::Icon { .. } => 0x45,
            HostMsg::Pet { .. } => 0x46,
            HostMsg::Mic { .. } => 0x47,
        }
    }
}

fn make(command: u8, payload: &[u8]) -> Vec<u8> {
    let mut f = vec![0u8; FRAME_BYTES];
    f[0] = command;
    f[1] = payload.len().min(MAX_PAYLOAD) as u8;
    let n = f[1] as usize;
    f[2..2 + n].copy_from_slice(&payload[..n]);
    let c = xor(&f);
    f[FRAME_BYTES - 1] = c;
    f
}

/// 一条消息 → 一帧或多帧
pub fn encode<T: Serialize + Coded>(msg: &T) -> Vec<Vec<u8>> {
    let json = serde_json::to_vec(msg).expect("报文总能序列化");
    let cmd = msg.command();
    if json.len() <= MAX_PAYLOAD {
        return vec![make(cmd, &json)];
    }
    let crc = ckp_crc(&json);
    let total = json.len().div_ceil(FRAG_DATA);
    let total = total.min(255);
    let mut out = Vec::with_capacity(total);
    for i in 0..total {
        let start = i * FRAG_DATA;
        let end = (start + FRAG_DATA).min(json.len());
        let mut p = Vec::with_capacity(FRAG_HEADER + FRAG_DATA);
        p.push(cmd);
        p.push(1); // 序号，暂时恒为 1
        p.push(i as u8);
        p.push(total as u8);
        p.extend_from_slice(&crc.to_le_bytes());
        p.extend_from_slice(&json[start..end]);
        out.push(make(FRAG, &p));
    }
    out
}

/// 单个 JSON 消息 → 帧
pub fn encode_one<T: Serialize + Coded>(msg: &T) -> Vec<u8> {
    encode(msg).pop().unwrap_or_else(|| make(msg.command(), b""))
}

/// 直接构造一帧（二进制负载用，不走 JSON）：负载最多 MAX_PAYLOAD 字节
pub fn raw_frame(command: u8, payload: &[u8]) -> Vec<u8> {
    make(command, payload)
}

fn ckp_crc(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    !crc
}

/// 收帧器：处理分片重组
pub struct Assembler {
    buf: Vec<u8>,
    total: u8,
    next: u8,
    crc: u32,
    cmd: u8,
}

impl Default for Assembler {
    fn default() -> Self {
        Assembler { buf: Vec::new(), total: 0, next: 0, crc: 0, cmd: 0 }
    }
}

impl Assembler {
    /// 吃一帧；整条消息收齐并校验通过时返回 (命令码, JSON 字节)
    pub fn feed(&mut self, frame: &[u8]) -> Option<(u8, Vec<u8>)> {
        if frame.len() != FRAME_BYTES {
            return None;
        }
        if frame[FRAME_BYTES - 1] != xor(frame) {
            return None;
        }
        let len = frame[1] as usize;
        if len > MAX_PAYLOAD {
            return None;
        }
        let payload = &frame[2..2 + len];
        let cmd = frame[0];
        if cmd != FRAG {
            return Some((cmd, payload.to_vec()));
        }
        if payload.len() < FRAG_HEADER {
            return None;
        }
        let inner = payload[0];
        let idx = payload[2];
        let total = payload[3];
        let crc = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
        if idx == 0 {
            self.buf.clear();
            self.total = total;
            self.next = 0;
            self.crc = crc;
            self.cmd = inner;
        }
        if idx != self.next || inner != self.cmd {
            self.buf.clear();
            return None;
        }
        self.buf.extend_from_slice(&payload[FRAG_HEADER..]);
        self.next += 1;
        if self.next == self.total {
            let ok = ckp_crc(&self.buf) == self.crc;
            let data = std::mem::take(&mut self.buf);
            self.next = 0;
            return ok.then_some((self.cmd, data));
        }
        None
    }
}

fn expect<T: DeserializeOwned>(got: Option<(u8, Vec<u8>)>, cmd: u8) -> Option<T> {
    let (c, data) = got?;
    if c != cmd {
        return None;
    }
    serde_json::from_slice(&data).ok()
}

pub fn decode_device(a: &mut Assembler, frame: &[u8]) -> Option<DeviceMsg> {
    let got = a.feed(frame)?;
    let cmd = got.0;
    let data = got.1;
    let _ = cmd;
    serde_json::from_slice(&data).ok()
}

pub fn decode_host(a: &mut Assembler, frame: &[u8]) -> Option<HostMsg> {
    let got = a.feed(frame)?;
    serde_json::from_slice(&got.1).ok()
}

#[cfg(test)]
mod tests {
    use super::{decode_device, decode_host, encode, Assembler, FRAME_BYTES};
    use crate::{DeviceMsg, DeviceProfile, HostMsg, ScreenFrame};

    #[test]
    fn small_message_is_one_frame() {
        let msg = DeviceMsg::Key { id: 3, down: true };
        let frames = encode(&msg);
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].len(), FRAME_BYTES);
        assert_eq!(frames[0][0], 0x02);
        let mut a = Assembler::default();
        assert_eq!(decode_device(&mut a, &frames[0]), Some(msg));
    }

    #[test]
    fn big_message_is_fragmented_and_verified() {
        let msg = HostMsg::Screen { seq: 1, frame: ScreenFrame::default() };
        let frames = encode(&msg);
        assert!(frames.len() > 1, "屏幕帧应当分片");
        let mut a = Assembler::default();
        let mut out = None;
        for f in &frames {
            if let Some(m) = decode_host(&mut a, f) {
                out = Some(m);
            }
        }
        assert_eq!(out, Some(msg));
    }

    #[test]
    fn icon_message_is_fragmented_and_round_trips() {
        use base64::Engine;
        let raw: Vec<u8> = (0..crate::ICON_BYTES).map(|i| (i * 7 % 256) as u8).collect();
        let data = base64::engine::general_purpose::STANDARD.encode(&raw);
        let msg = HostMsg::Icon { seq: 5, id: 0xdead_beef, w: 24, h: 24, data };
        let frames = encode(&msg);
        assert!(frames.len() > 30, "1.7 KB 的图应分成几十帧，实际 {}", frames.len());
        let mut a = Assembler::default();
        let mut out = None;
        for f in &frames {
            if let Some(m) = decode_host(&mut a, f) {
                out = Some(m);
            }
        }
        assert_eq!(out, Some(msg));
    }

    #[test]
    fn audio_frame_round_trip() {
        let pcm: Vec<u8> = (0..60u8).collect();
        let f = super::raw_frame(super::AUDIO, &pcm);
        assert_eq!(super::audio_payload(&f), Some(&pcm[..]));
        let mut bad = f.clone();
        bad[5] ^= 1;
        assert_eq!(super::audio_payload(&bad), None);
    }

    #[test]
    fn bad_checksum_rejected() {
        let msg = DeviceMsg::Knob { delta: 1 };
        let mut f = encode(&msg).remove(0);
        f[10] ^= 0xFF;
        let mut a = Assembler::default();
        assert_eq!(decode_device(&mut a, &f), None);
    }

    #[test]
    fn corrupted_fragment_is_dropped() {
        let msg = HostMsg::Config { seq: 9, rev: 2, profile: DeviceProfile::default() };
        let mut frames = encode(&msg);
        let mid = frames.len() / 2;
        frames[mid][20] ^= 0xFF;
        let mut a = Assembler::default();
        let mut got = Vec::new();
        for f in &frames {
            if let Some(m) = decode_host(&mut a, f) {
                got.push(m);
            }
        }
        assert!(got.is_empty(), "分片损坏应整条丢弃");
    }
}
