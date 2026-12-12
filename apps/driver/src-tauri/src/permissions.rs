//! 系统权限的实时状态，以及跳转到对应的系统设置页。
//!
//! Windows 上一般无需授权；macOS 需要辅助功能（模拟按键、粘贴）和输入监控两项授权。
//! 录音用键盘自带的麦克风，不需要电脑的麦克风和语音识别权限。

use serde::{Deserialize, Serialize};
use crate::i18n::tr;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PermId {
    Bluetooth,
    InputMonitoring,
    Accessibility,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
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

pub const ALL: [PermId; 3] = [PermId::Bluetooth, PermId::InputMonitoring, PermId::Accessibility];

fn meta(id: PermId) -> (&'static str, &'static str) {
    match id {
        PermId::Bluetooth => (tr("蓝牙", "Bluetooth"), tr("蓝牙连接键盘", "connecting the keyboard over Bluetooth")),
        PermId::InputMonitoring => (tr("输入监控", "Input Monitoring"), tr("输入法整理快捷键", "the IME polish shortcut")),
        PermId::Accessibility => (tr("辅助功能", "Accessibility"), tr("按键映射、文字写入", "key mapping and typing")),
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

    pub fn status(_: PermId) -> PermStatus {
        PermStatus::NotRequired
    }

    pub fn settings_url(id: PermId) -> Option<&'static str> {
        match id {
            PermId::Bluetooth => Some("ms-settings:bluetooth"),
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

    /// CBManagerAuthorization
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
                PermId::Bluetooth => map(class_int("CBManager", "authorization"), 3, &[1, 2]),
            }
        }
    }

    pub fn settings_url(id: PermId) -> Option<&'static str> {
        Some(match id {
            PermId::Bluetooth => "x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth",
            PermId::InputMonitoring => "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
            PermId::Accessibility => "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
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
