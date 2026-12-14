//! 录音：音频来自键盘上的 INMP441 麦克风。
//!
//! 键盘经 USB 连接时会作为 USB 音频设备（UAC1，16 kHz 单声道）出现在系统里，
//! 这里通过系统麦克风接口（cpal）打开它，选中该设备后键盘才开始采集。
//! 经蓝牙连接时没有 USB 音频，退回 CKP 音频帧：电脑发 `Mic{on:true}`，键盘持续上报
//! 命令码 0x0A 的 PCM 帧，读取线程把它们交给 [`Sink`]。两者都没有时用系统默认麦克风。

use anyhow::Result;
use std::sync::atomic::{AtomicU32, Ordering};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

pub const TARGET_RATE: u32 = ckp::frame::AUDIO_RATE;

/// 收键盘音频帧的缓冲。读取线程调 push，录音结束时取走
#[derive(Default)]
pub struct Sink {
    pcm: Mutex<Vec<i16>>,
    chunks: AtomicU32,
}

impl Sink {
    /// 一个音频帧的负载：16 位小端采样
    pub fn push(&self, bytes: &[u8]) {
        let mut pcm = self.pcm.lock().unwrap();
        // 最多存 5 分钟，防止键盘异常一直发
        if pcm.len() >= TARGET_RATE as usize * 300 {
            return;
        }
        pcm.extend(bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])));
        self.chunks.fetch_add(1, Ordering::Relaxed);
    }

    pub fn received(&self) -> u32 {
        self.chunks.load(Ordering::Relaxed)
    }
}

/// 键盘作为 USB 麦克风枚举时的设备名（固件里的 USB 产品名）
const KEYBOARD_MIC_NAME: &str = "CtrlVibe";

enum Source {
    /// 系统麦克风接口（键盘的 USB 音频设备，或没有键盘时的默认麦克风）
    Os { stop: mpsc::Sender<()>, done: mpsc::Receiver<Result<Vec<f32>>>, frames: Arc<AtomicU32> },
    /// 键盘经蓝牙连接时没有 USB 音频，退回 CKP 音频帧
    Ckp(Arc<Sink>),
}

pub struct Recording {
    source: Source,
}

impl Recording {
    /// 开始录音。优先级：键盘的 USB 麦克风 → 键盘的 CKP 音频（蓝牙）→ 系统默认麦克风
    pub fn start(core: &crate::engine::Core) -> Result<Self> {
        if let Some(name) = keyboard_mic() {
            log::info!("使用键盘麦克风：{name}");
            return Self::start_os(Some(name));
        }
        if let Ok(sink) = core.mic_begin() {
            return Ok(Recording { source: Source::Ckp(sink) });
        }
        Self::start_os(None)
    }

    fn start_os(device_name: Option<String>) -> Result<Self> {
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<()>>();
        let (done_tx, done_rx) = mpsc::channel::<Result<Vec<f32>>>();
        let frames = Arc::new(AtomicU32::new(0));
        let counter = frames.clone();
        // cpal 的音频流不能跨线程移动，所以由专门的线程持有它
        thread::Builder::new().name("ctrlvibe-mic".into()).spawn(move || {
            let samples = Arc::new(Mutex::new(Vec::<f32>::with_capacity(TARGET_RATE as usize * 30)));
            let (stream, rate, channels) = match open(device_name.as_deref(), samples.clone(), counter) {
                Ok(v) => v,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            if let Err(e) = stream.play() {
                let _ = ready_tx.send(Err(tanyhow!("麦克风无法开始录音：{e}", "Microphone cannot start recording: {e}")));
                return;
            }
            let _ = ready_tx.send(Ok(()));
            let _ = stop_rx.recv();
            drop(stream);
            let raw = std::mem::take(&mut *samples.lock().unwrap());
            let _ = done_tx.send(Ok(to_mono_16k(&raw, channels, rate)));
        })?;
        ready_rx.recv().map_err(|_| tanyhow!("录音线程意外退出", "Recording thread exited unexpectedly"))??;
        Ok(Recording { source: Source::Os { stop: stop_tx, done: done_rx, frames } })
    }

    /// 已经收到的音频块数，用来判断麦克风有没有在送音频
    pub fn received(&self) -> u32 {
        match &self.source {
            Source::Os { frames, .. } => frames.load(Ordering::Relaxed),
            Source::Ckp(sink) => sink.received(),
        }
    }

    /// 停止录音，返回 16 kHz 单声道采样。CKP 来源会阻塞最多约 1 秒等键盘发完缓冲，要在阻塞线程里调
    pub fn finish(self, core: &crate::engine::Core) -> Result<Vec<f32>> {
        match self.source {
            Source::Os { stop, done, .. } => {
                let _ = stop.send(());
                done.recv().map_err(|_| tanyhow!("录音线程意外退出", "Recording thread exited unexpectedly"))?
            }
            Source::Ckp(sink) => {
                core.mic_end();
                // 缓冲里剩下的还在路上：连续 100 ms 没有新帧就算发完，最多等 1 秒
                let t0 = Instant::now();
                loop {
                    let n = sink.received();
                    std::thread::sleep(Duration::from_millis(100));
                    if sink.received() == n || t0.elapsed() > Duration::from_secs(1) {
                        break;
                    }
                }
                core.mic_release();
                if sink.received() == 0 {
                    return Err(tanyhow!(
                        "键盘没有送来音频（固件需要更新到支持麦克风的版本）",
                        "The keyboard sent no audio (the firmware must be updated to a version with microphone support)"
                    ));
                }
                let pcm = std::mem::take(&mut *sink.pcm.lock().unwrap());
                Ok(pcm.iter().map(|s| *s as f32 / 32768.0).collect())
            }
        }
    }
}

fn device_name(d: &cpal::Device) -> Option<String> {
    d.description().ok().map(|x| x.name().to_string())
}

/// 系统里有没有键盘枚举出来的 USB 麦克风，有就返回它的名字
pub fn keyboard_mic() -> Option<String> {
    let host = cpal::default_host();
    host.input_devices().ok()?.filter_map(|d| device_name(&d)).find(|n| n.contains(KEYBOARD_MIC_NAME))
}

fn open(name: Option<&str>, samples: Arc<Mutex<Vec<f32>>>, frames: Arc<AtomicU32>) -> Result<(cpal::Stream, u32, u16)> {
    let host = cpal::default_host();
    let device = match name {
        Some(n) => host
            .input_devices()
            .ok()
            .and_then(|mut it| it.find(|d| device_name(d).as_deref() == Some(n)))
            .ok_or_else(|| tanyhow!("没有找到键盘麦克风", "Keyboard microphone not found"))?,
        None => host.default_input_device().ok_or_else(|| tanyhow!("没有找到麦克风", "No microphone found"))?,
    };
    let supported = device.default_input_config().map_err(|e| tanyhow!("读不到麦克风参数：{e}", "Cannot read microphone settings: {e}"))?;
    let format = supported.sample_format();
    let config: StreamConfig = supported.config();
    let rate = config.sample_rate;
    let channels = config.channels;
    let err = |e| log::warn!("录音出错：{e}");
    let stream = match format {
        SampleFormat::F32 => {
            let (s, f) = (samples.clone(), frames.clone());
            device.build_input_stream::<f32, _, _>(
                config,
                move |data, _| {
                    f.fetch_add(1, Ordering::Relaxed);
                    s.lock().unwrap().extend_from_slice(data)
                },
                err,
                None,
            )
        }
        SampleFormat::I16 => {
            let (s, f) = (samples.clone(), frames.clone());
            device.build_input_stream::<i16, _, _>(
                config,
                move |data, _| {
                    f.fetch_add(1, Ordering::Relaxed);
                    s.lock().unwrap().extend(data.iter().map(|v| *v as f32 / 32768.0))
                },
                err,
                None,
            )
        }
        SampleFormat::U16 => {
            let (s, f) = (samples.clone(), frames.clone());
            device.build_input_stream::<u16, _, _>(
                config,
                move |data, _| {
                    f.fetch_add(1, Ordering::Relaxed);
                    s.lock().unwrap().extend(data.iter().map(|v| (*v as f32 - 32768.0) / 32768.0))
                },
                err,
                None,
            )
        }
        SampleFormat::I32 => {
            let (s, f) = (samples.clone(), frames.clone());
            device.build_input_stream::<i32, _, _>(
                config,
                move |data, _| {
                    f.fetch_add(1, Ordering::Relaxed);
                    s.lock().unwrap().extend(data.iter().map(|v| *v as f32 / 2147483648.0))
                },
                err,
                None,
            )
        }
        other => return Err(tanyhow!("不支持的麦克风采样格式：{other:?}", "Unsupported microphone sample format: {other:?}")),
    }
    .map_err(|e| tanyhow!("打不开麦克风：{e}", "Cannot open the microphone: {e}"))?;
    Ok((stream, rate, channels))
}

/// 混成单声道并线性重采样到 16 kHz。语音识别用这个精度足够
pub fn to_mono_16k(raw: &[f32], channels: u16, rate: u32) -> Vec<f32> {
    let ch = channels.max(1) as usize;
    let mono: Vec<f32> = raw.chunks(ch).map(|c| c.iter().sum::<f32>() / c.len() as f32).collect();
    if rate == TARGET_RATE || mono.is_empty() {
        return mono;
    }
    let ratio = rate as f64 / TARGET_RATE as f64;
    let out_len = (mono.len() as f64 / ratio).floor() as usize;
    (0..out_len)
        .map(|i| {
            let pos = i as f64 * ratio;
            let idx = pos as usize;
            let frac = (pos - idx as f64) as f32;
            let a = mono[idx];
            let b = *mono.get(idx + 1).unwrap_or(&a);
            a + (b - a) * frac
        })
        .collect()
}

pub fn encode_wav(samples: &[f32]) -> Vec<u8> {
    let spec = hound::WavSpec { channels: 1, sample_rate: TARGET_RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int };
    let mut buf = std::io::Cursor::new(Vec::with_capacity(44 + samples.len() * 2));
    {
        let mut w = hound::WavWriter::new(&mut buf, spec).expect("WAV 头总能写进内存");
        for s in samples {
            let _ = w.write_sample((s.clamp(-1.0, 1.0) * 32767.0) as i16);
        }
        let _ = w.finalize();
    }
    buf.into_inner()
}

/// 录音的最大音量（0–1），用来判断是不是根本没说话
pub fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0f32, |m, s| m.max(s.abs()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_16k() {
        let raw: Vec<f32> = (0..48_000 * 2).map(|i| ((i / 2) as f32 / 100.0).sin() * 0.5).collect();
        let out = to_mono_16k(&raw, 2, 48_000);
        assert_eq!(out.len(), 16_000);
        assert!(peak(&out) > 0.4);
    }

    #[test]
    fn sink_and_wav() {
        let sink = Sink::default();
        let bytes: Vec<u8> = (0..30i16).flat_map(|i| (i * 1000).to_le_bytes()).collect();
        sink.push(&bytes);
        sink.push(&bytes);
        assert_eq!(sink.received(), 2);
        let pcm = sink.pcm.lock().unwrap().clone();
        assert_eq!(pcm.len(), 60);
        assert_eq!(pcm[29], 29_000);
        let f: Vec<f32> = pcm.iter().map(|s| *s as f32 / 32768.0).collect();
        let wav = encode_wav(&f);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(wav.len(), 44 + 60 * 2);
        assert!(peak(&f) > 0.8);
    }
}
