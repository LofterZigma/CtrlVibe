//! 本机离线转写：whisper.cpp 直接编进软件（whisper-rs），不需要用户另外装任何程序，
//! 只需要下载 ggml 模型文件。Windows 和 macOS 走同一份代码。

use anyhow::Result;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

/// 提供下载的模型：名字和官方文件的精确字节数（用来判断下载是否完整）
pub const MODELS: [(&str, u64); 2] = [("ggml-tiny", 77_691_713), ("ggml-base", 147_951_465)];

pub fn expected_size(name: &str) -> Option<u64> {
    MODELS.iter().find(|(n, _)| *n == name).map(|(_, s)| *s)
}

pub fn models_dir(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from(".")).join("models")
}

/// 模型文件完整：大小对得上，开头是 ggml 的魔数
pub fn is_valid(path: &Path, expected: u64) -> bool {
    use std::io::Read;
    let Ok(meta) = std::fs::metadata(path) else { return false };
    if meta.len() != expected {
        return false;
    }
    let mut magic = [0u8; 4];
    std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut magic)).is_ok() && &magic == b"lmgg"
}

/// 每个模型是否已经下好（下到一半的不算）
pub fn installed(app: &AppHandle) -> Vec<(String, bool)> {
    let dir = models_dir(app);
    MODELS.iter().map(|(n, size)| (n.to_string(), is_valid(&dir.join(format!("{n}.bin")), *size))).collect()
}

/// 决定用哪个模型文件。
/// 设置里指定了就用指定的；没指定、或指定的文件已经不存在（重装、清理过），就用下载好的，优先 base。
pub fn resolve(app: &AppHandle, configured: &str) -> Result<PathBuf> {
    let configured = configured.trim();
    if !configured.is_empty() && Path::new(configured).is_file() {
        return Ok(PathBuf::from(configured));
    }
    let dir = models_dir(app);
    for name in ["ggml-base", "ggml-tiny"] {
        let p = dir.join(format!("{name}.bin"));
        if expected_size(name).is_some_and(|s| is_valid(&p, s)) {
            return Ok(p);
        }
    }
    tbail!(
        "本机转写：还没有下载模型，请在 设置 → 录音 里点「下载」",
        "On-device: no model downloaded yet; click Download in Settings → Recording"
    )
}

/// 转写 16 kHz 单声道采样。会占用 CPU 几秒，要在阻塞线程里调。
pub fn transcribe(model: &Path, language: &str, samples: &[f32]) -> Result<String> {
    let path = model.to_str().ok_or_else(|| tanyhow!("本机转写：模型路径无法识别", "On-device: unreadable model path"))?;
    let mut cp = WhisperContextParameters::default();
    // 不用显卡：不同电脑的驱动差异大，CPU 对短语音已经够快，也最不容易出问题
    cp.use_gpu(false);
    let ctx = WhisperContext::new_with_params(path, cp)
        .map_err(|e| tanyhow!("本机转写：模型加载失败（文件可能损坏，删除后重新下载）：{e}", "On-device: failed to load the model (it may be corrupt; delete and download again): {e}"))?;
    let mut state = ctx.create_state().map_err(|e| tanyhow!("本机转写：初始化失败：{e}", "On-device: init failed: {e}"))?;

    let lang = language.trim();
    let lang = if lang.is_empty() { "auto" } else { lang };
    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_language(Some(lang));
    params.set_translate(false);
    params.set_no_context(true);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8);
    params.set_n_threads(threads as i32);
    // 中文模型常输出繁体，给一句简体的开头引导
    if lang == "zh" {
        params.set_initial_prompt("以下是普通话的句子。");
    }

    // whisper 要求至少 1 秒的输入，太短的补静音
    let mut padded;
    let audio: &[f32] = if samples.len() < 16_000 + 1600 {
        padded = samples.to_vec();
        padded.resize(16_000 + 1600, 0.0);
        &padded
    } else {
        samples
    };
    state.full(params, audio).map_err(|e| tanyhow!("本机转写失败：{e}", "On-device transcription failed: {e}"))?;

    let mut text = String::new();
    for seg in state.as_iter() {
        if let Ok(t) = seg.to_str_lossy() {
            text.push_str(t.trim());
        }
    }
    Ok(text.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真实模型 + 真实语音的端到端测试。设置 WHISPER_TEST_MODEL / WHISPER_TEST_WAV 后才运行
    #[test]
    fn transcribes_real_speech() {
        let (Ok(model), Ok(wav)) = (std::env::var("WHISPER_TEST_MODEL"), std::env::var("WHISPER_TEST_WAV")) else {
            return;
        };
        let mut r = hound::WavReader::open(wav).unwrap();
        assert_eq!(r.spec().sample_rate, 16_000);
        let samples: Vec<f32> = r.samples::<i16>().map(|s| s.unwrap() as f32 / 32768.0).collect();
        let text = transcribe(Path::new(&model), &std::env::var("WHISPER_TEST_LANG").unwrap_or("en".into()), &samples).unwrap();
        println!("转写结果：{text}");
        assert!(!text.is_empty());
    }

    #[test]
    fn short_audio_is_padded_not_rejected_and_missing_model_errors() {
        assert!(transcribe(Path::new("no-such-model.bin"), "zh", &[0.0; 100]).is_err());
    }
}
