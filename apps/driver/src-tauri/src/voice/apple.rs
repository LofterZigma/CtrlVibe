//! 苹果自带的语音识别（macOS）。
//!
//! 识别由 `macos/apple_asr.swift` 编成的静态库完成（SFSpeechRecognizer，强制本机识别）。
//! 录音仍用本程序自己的录音模块，所以键盘的麦克风也能用。其它系统上这些函数都返回「仅 macOS」。

use anyhow::Result;

#[cfg(all(target_os = "macos", apple_asr))]
mod ffi {
    use std::ffi::{c_char, c_float};
    extern "C" {
        pub fn cv_apple_auth(ask: i32) -> i32;
        pub fn cv_apple_on_device(locale: *const c_char) -> i32;
        pub fn cv_apple_asr(
            samples: *const c_float,
            count: i32,
            locale: *const c_char,
            out: *mut c_char,
            out_cap: i32,
            err: *mut c_char,
            err_cap: i32,
        ) -> i32;
    }
}

/// 语音识别权限：0 未决定 / 1 被拒绝 / 2 已授权
#[cfg(all(target_os = "macos", apple_asr))]
pub fn auth(ask: bool) -> i32 {
    unsafe { ffi::cv_apple_auth(ask as i32) }
}
#[cfg(not(all(target_os = "macos", apple_asr)))]
pub fn auth(_ask: bool) -> i32 {
    1
}

/// 该语言能否在本机识别：Some(true) 可以；Some(false) 缺模型；None 系统不支持该语言
#[cfg(all(target_os = "macos", apple_asr))]
pub fn on_device(language: &str) -> Option<bool> {
    let c = std::ffi::CString::new(language).ok()?;
    match unsafe { ffi::cv_apple_on_device(c.as_ptr()) } {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}
#[cfg(not(all(target_os = "macos", apple_asr)))]
pub fn on_device(_language: &str) -> Option<bool> {
    None
}

#[cfg(all(target_os = "macos", apple_asr))]
fn recognize_blocking(samples: &[f32], language: &str) -> Result<String> {
    use std::ffi::{c_char, CStr, CString};
    // 第一次用时弹出权限窗口并等用户回答
    if auth(true) != 2 {
        return Err(tanyhow!(
            "没有语音识别权限，请在「系统设置 → 隐私与安全性 → 语音识别」里允许 CtrlVibe",
            "Speech Recognition is not allowed. Enable CtrlVibe in System Settings → Privacy & Security → Speech Recognition"
        ));
    }
    let lang = CString::new(language).unwrap_or_default();
    let mut out = vec![0 as c_char; 64 * 1024];
    let mut err = vec![0 as c_char; 2048];
    let rc = unsafe {
        ffi::cv_apple_asr(samples.as_ptr(), samples.len() as i32, lang.as_ptr(), out.as_mut_ptr(), out.len() as i32, err.as_mut_ptr(), err.len() as i32)
    };
    if rc != 0 {
        let msg = unsafe { CStr::from_ptr(err.as_ptr()) }.to_string_lossy().into_owned();
        return Err(anyhow::anyhow!("{}: {msg}", crate::i18n::tr("苹果语音识别", "Apple speech")));
    }
    let text = unsafe { CStr::from_ptr(out.as_ptr()) }.to_string_lossy().trim().to_string();
    Ok(text)
}
#[cfg(not(all(target_os = "macos", apple_asr)))]
fn recognize_blocking(_samples: &[f32], _language: &str) -> Result<String> {
    Err(tanyhow!("苹果语音识别只能在 macOS 上使用", "Apple speech recognition is only available on macOS"))
}

pub async fn recognize(samples: Vec<f32>, language: String) -> Result<String> {
    tokio::task::spawn_blocking(move || recognize_blocking(&samples, &language))
        .await
        .map_err(|e| tanyhow!("苹果语音识别：内部错误：{e}", "Apple speech: internal error: {e}"))?
}
