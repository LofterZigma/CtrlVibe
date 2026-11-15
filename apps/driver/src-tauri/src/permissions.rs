//! 系统权限的实时状态，以及跳转到对应的系统设置页。
//!
//! Windows 上除麦克风外一般无需授权；macOS 需要辅助功能（模拟按键、粘贴）和输入监控两项授权。

use serde::{Deserialize, Serialize};
use crate::i18n::tr;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PermId {
    Bluetooth,
    InputMonitoring,
    Accessibility,
    Microphone,
    SpeechRecognition,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PermStatus {
    Granted,
    Denied,
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    NotDetermined,
    /// 这个平台不需要这项授权
    NotRequired,
    Unknown,
}

impl PermStatus {
    /// 未知状态不拦功能，免得误判把用户挡在外面
    pub fn usable(self) -> bool {
        !matches!(self, PermStatus::Denied | PermStatus::NotDetermined)
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Permission {
    pub id: PermId,
    pub name: &'static str,
    pub status: PermStatus,
    /// 这项权限管着哪些功能
    pub affects: &'static str,
    pub can_open: bool,
}

pub const ALL: [PermId; 5] =
    [PermId::Bluetooth, PermId::InputMonitoring, PermId::Accessibility, PermId::Microphone, PermId::SpeechRecognition];

fn meta(id: PermId) -> (&'static str, &'static str) {
    match id {
        PermId::Bluetooth => (tr("蓝牙", "Bluetooth"), tr("蓝牙连接键盘", "connecting the keyboard over Bluetooth")),
        PermId::InputMonitoring => (tr("输入监控", "Input Monitoring"), tr("输入法整理快捷键", "the IME polish shortcut")),
        PermId::Accessibility => (tr("辅助功能", "Accessibility"), tr("按键映射、文字写入", "key mapping and typing")),
        PermId::Microphone => (tr("麦克风", "Microphone"), tr("内部语音转化（录音）", "built-in speech (recording)")),
        PermId::SpeechRecognition => (tr("语音识别", "Speech Recognition"), tr("内部语音转化", "built-in speech")),
    }
}

pub fn check(id: PermId) -> PermStatus {
    platform::status(id)
}

pub fn check_all() -> Vec<Permission> {
    ALL.iter()
        .map(|&id| {
            let (name, affects) = meta(id);
            Permission { id, name, status: check(id), affects, can_open: platform::settings_url(id).is_some() }
        })
        .collect()
}

pub fn open_settings(id: PermId) -> anyhow::Result<()> {
    match platform::settings_url(id) {
        Some(url) => crate::actions::open_external(url),
        None => tbail!("这个平台上不需要单独设置这项权限", "This permission is not needed on this platform"),
    }
}

#[cfg(windows)]
mod platform {
    use super::{PermId, PermStatus};
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;

    const MIC: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";

    fn value(root: winreg::HKEY, path: &str) -> Option<String> {
        RegKey::predef(root).open_subkey(path).ok()?.get_value::<String, _>("Value").ok()
    }

    fn microphone() -> PermStatus {
        // 「允许访问麦克风」总开关（本机、当前用户）和「允许桌面应用访问麦克风」
        let checks = [
            value(HKEY_LOCAL_MACHINE, MIC),
            value(HKEY_CURRENT_USER, MIC),
            value(HKEY_CURRENT_USER, &format!(r"{MIC}\NonPackaged")),
        ];
        if checks.iter().flatten().any(|v| v.eq_ignore_ascii_case("Deny")) {
            PermStatus::Denied
        } else if checks.iter().all(Option::is_none) {
            PermStatus::Unknown
        } else {
            PermStatus::Granted
        }
    }

    pub fn status(id: PermId) -> PermStatus {
        match id {
            PermId::Microphone => microphone(),
            _ => PermStatus::NotRequired,
        }
    }

    pub fn settings_url(id: PermId) -> Option<&'static str> {
        match id {
            PermId::Bluetooth => Some("ms-settings:bluetooth"),
            PermId::Microphone => Some("ms-settings:privacy-microphone"),
            PermId::SpeechRecognition => Some("ms-settings:privacy-speech"),
            _ => None,
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    //! 直接用 Objective-C 运行时查询授权状态，不额外引入绑定库
    use super::{PermId, PermStatus};
    use std::ffi::{c_char, c_void, CString};

    type Id = *mut c_void;
    type Sel = *mut c_void;

    #[link(name = "objc")]
    extern "C" {
        fn objc_getClass(name: *const c_char) -> Id;
        fn sel_registerName(name: *const c_char) -> Sel;
        fn objc_msgSend();
    }
    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> bool;
    }
    #[link(name = "IOKit", kind = "framework")]
    extern "C" {
        fn IOHIDCheckAccess(request: u32) -> u32;
    }
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}
    #[link(name = "Speech", kind = "framework")]
    extern "C" {}
    #[link(name = "CoreBluetooth", kind = "framework")]
    extern "C" {}
    #[link(name = "Foundation", kind = "framework")]
    extern "C" {}

    unsafe fn class(name: &str) -> Id {
        let c = CString::new(name).unwrap();
        objc_getClass(c.as_ptr())
    }
    unsafe fn sel(name: &str) -> Sel {
        let c = CString::new(name).unwrap();
        sel_registerName(c.as_ptr())
    }
    /// [cls sel] → NSInteger
    unsafe fn class_int(cls: &str, s: &str) -> Option<isize> {
        let c = class(cls);
        if c.is_null() {
            return None;
        }
        let f: unsafe extern "C" fn(Id, Sel) -> isize = std::mem::transmute(objc_msgSend as *const ());
        Some(f(c, sel(s)))
    }

    unsafe fn mic() -> Option<isize> {
        let ns = class("NSString");
        let make: unsafe extern "C" fn(Id, Sel, *const c_char) -> Id = std::mem::transmute(objc_msgSend as *const ());
        let soun = CString::new("soun").unwrap(); // AVMediaTypeAudio
        let media = make(ns, sel("stringWithUTF8String:"), soun.as_ptr());
        let dev = class("AVCaptureDevice");
        if dev.is_null() {
            return None;
        }
        let f: unsafe extern "C" fn(Id, Sel, Id) -> isize = std::mem::transmute(objc_msgSend as *const ());
        Some(f(dev, sel("authorizationStatusForMediaType:"), media))
    }

    /// AVAuthorizationStatus / SFSpeechRecognizerAuthorizationStatus / CBManagerAuthorization
    fn map(v: Option<isize>, granted: isize, denied: &[isize]) -> PermStatus {
        match v {
            None => PermStatus::Unknown,
            Some(0) => PermStatus::NotDetermined,
            Some(x) if x == granted => PermStatus::Granted,
            Some(x) if denied.contains(&x) => PermStatus::Denied,
            _ => PermStatus::Unknown,
        }
    }

    pub fn status(id: PermId) -> PermStatus {
        unsafe {
            match id {
                PermId::Accessibility => {
                    if AXIsProcessTrusted() {
                        PermStatus::Granted
                    } else {
                        PermStatus::Denied
                    }
                }
                // kIOHIDRequestTypeListenEvent = 1；返回 0 已授权，1 拒绝，2 未决定
                PermId::InputMonitoring => match IOHIDCheckAccess(1) {
                    0 => PermStatus::Granted,
                    1 => PermStatus::Denied,
                    _ => PermStatus::NotDetermined,
                },
                PermId::Microphone => map(mic(), 3, &[1, 2]),
                PermId::SpeechRecognition => map(class_int("SFSpeechRecognizer", "authorizationStatus"), 3, &[1, 2]),
                PermId::Bluetooth => map(class_int("CBManager", "authorization"), 3, &[1, 2]),
            }
        }
    }

    pub fn settings_url(id: PermId) -> Option<&'static str> {
        Some(match id {
            PermId::Bluetooth => "x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth",
            PermId::InputMonitoring => "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
            PermId::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
            PermId::Microphone => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
            PermId::SpeechRecognition => "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition",
        })
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::{PermId, PermStatus};
    pub fn status(_: PermId) -> PermStatus {
        PermStatus::NotRequired
    }
    pub fn settings_url(_: PermId) -> Option<&'static str> {
        None
    }
}
