//! 麦克风录音。cpal 的音频流不能跨线程移动，所以每次录音开一个线程持有它，停止时把采样交回来。

use anyhow::Result;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;

pub const TARGET_RATE: u32 = 16_000;

pub struct Recording {
    stop: mpsc::Sender<()>,
    done: mpsc::Receiver<Result<Vec<f32>>>,
}

impl Recording {
    /// 开始录音。打不开麦克风时直接报错
    pub fn start() -> Result<Self> {
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (ready_tx, ready_rx) = mpsc::channel::<Result<()>>();
        let (done_tx, done_rx) = mpsc::channel::<Result<Vec<f32>>>();
        thread::Builder::new().name("ctrlvibe-mic".into()).spawn(move || {
            let samples = Arc::new(Mutex::new(Vec::<f32>::with_capacity(TARGET_RATE as usize * 30)));
            let (stream, rate, channels) = match open(samples.clone()) {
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
        Ok(Recording { stop: stop_tx, done: done_rx })
    }

    /// 停止录音，返回 16kHz 单声道采样
    pub fn finish(self) -> Result<Vec<f32>> {
        let _ = self.stop.send(());
        self.done.recv().map_err(|_| tanyhow!("录音线程意外退出", "Recording thread exited unexpectedly"))?
    }
}

fn open(samples: Arc<Mutex<Vec<f32>>>) -> Result<(cpal::Stream, u32, u16)> {
    let host = cpal::default_host();
    let device = host.default_input_device().ok_or_else(|| tanyhow!("没有找到麦克风", "No microphone found"))?;
    let supported = device.default_input_config().map_err(|e| tanyhow!("读不到麦克风参数：{e}", "Cannot read microphone settings: {e}"))?;
    let format = supported.sample_format();
    let config: StreamConfig = supported.config();
    let rate = config.sample_rate;
    let channels = config.channels;
    let err = |e| log::warn!("录音出错：{e}");
    let stream = match format {
        SampleFormat::F32 => {
            let s = samples.clone();
            device.build_input_stream::<f32, _, _>(config, move |data, _| s.lock().unwrap().extend_from_slice(data), err, None)
        }
        SampleFormat::I16 => {
            let s = samples.clone();
            device.build_input_stream::<i16, _, _>(
                config,
                move |data, _| s.lock().unwrap().extend(data.iter().map(|v| *v as f32 / 32768.0)),
                err,
                None,
            )
        }
        SampleFormat::U16 => {
            let s = samples.clone();
            device.build_input_stream::<u16, _, _>(
                config,
                move |data, _| s.lock().unwrap().extend(data.iter().map(|v| (*v as f32 - 32768.0) / 32768.0)),
                err,
                None,
            )
        }
        SampleFormat::I32 => {
            let s = samples.clone();
            device.build_input_stream::<i32, _, _>(
                config,
                move |data, _| s.lock().unwrap().extend(data.iter().map(|v| *v as f32 / 2147483648.0)),
                err,
                None,
            )
        }
        other => return Err(tanyhow!("不支持的麦克风采样格式：{other:?}", "Unsupported microphone sample format: {other:?}")),
    }
    .map_err(|e| tanyhow!("打不开麦克风：{e}", "Cannot open the microphone: {e}"))?;
    Ok((stream, rate, channels))
}

/// 混成单声道并线性重采样到 16kHz。语音识别用这个精度足够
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
    fn resample_and_wav() {
        let raw: Vec<f32> = (0..48_000 * 2).map(|i| ((i / 2) as f32 / 100.0).sin() * 0.5).collect();
        let out = to_mono_16k(&raw, 2, 48_000);
        assert_eq!(out.len(), 16_000);
        let wav = encode_wav(&out);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(wav.len(), 44 + 16_000 * 2);
        assert!(peak(&out) > 0.4);
    }
}
