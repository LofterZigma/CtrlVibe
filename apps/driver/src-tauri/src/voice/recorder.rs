//! 录音：音频来自键盘上的 INMP441 麦克风，不使用电脑的麦克风。
//!
//! 流程：电脑发 `Mic{on:true}`，键盘开始通过 CKP 音频帧（命令码 0x0A）持续上报
//! 16 kHz、16 位、单声道的 PCM；读取线程把这些采样交给 [`Sink`]，停止时发 `Mic{on:false}`
//! 并等键盘把缓冲里剩下的发完。

use anyhow::Result;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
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

pub struct Recording {
    sink: Arc<Sink>,
}

impl Recording {
    /// 开始录音：打开键盘麦克风。键盘没连接时直接报错
    pub fn start(core: &crate::engine::Core) -> Result<Self> {
        let sink = core.mic_begin().map_err(|e| anyhow::anyhow!(e))?;
        Ok(Recording { sink })
    }

    /// 已经收到的音频帧数，用来判断键盘有没有在送音频
    pub fn received(&self) -> u32 {
        self.sink.received()
    }

    /// 停止录音，返回 16 kHz 单声道采样。会阻塞最多约 1 秒等键盘发完缓冲，要在阻塞线程里调
    pub fn finish(self, core: &crate::engine::Core) -> Result<Vec<f32>> {
        core.mic_end();
        // 缓冲里剩下的还在路上：连续 100 ms 没有新帧就算发完，最多等 1 秒
        let t0 = Instant::now();
        loop {
            let n = self.sink.received();
            std::thread::sleep(Duration::from_millis(100));
            if self.sink.received() == n || t0.elapsed() > Duration::from_secs(1) {
                break;
            }
        }
        core.mic_release();
        if self.sink.received() == 0 {
            return Err(tanyhow!(
                "键盘没有送来音频（固件需要更新到支持麦克风的版本）",
                "The keyboard sent no audio (the firmware must be updated to a version with microphone support)"
            ));
        }
        let pcm = std::mem::take(&mut *self.sink.pcm.lock().unwrap());
        Ok(pcm.iter().map(|s| *s as f32 / 32768.0).collect())
    }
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
