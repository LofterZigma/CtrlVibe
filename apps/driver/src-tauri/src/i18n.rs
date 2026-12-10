//! 后端文案的语言：提示信息、键盘屏幕上的文字、托盘菜单。
//! 每处文案就地写中英两份，按当前语言取一份。

use std::sync::atomic::{AtomicBool, Ordering};

static EN: AtomicBool = AtomicBool::new(false);

pub fn set_english(en: bool) {
    EN.store(en, Ordering::Relaxed);
}

pub fn en() -> bool {
    EN.load(Ordering::Relaxed)
}

pub fn tr(zh: &'static str, en_text: &'static str) -> &'static str {
    if en() {
        en_text
    } else {
        zh
    }
}

/// 拨杆档位名的显示形式。出厂的三个默认名（只读/询问/自动）随语言显示，用户改过的名字原样返回
pub fn switch_label(name: &str) -> String {
    const DEFAULTS: [(&str, &str); 3] = [("只读", "Read-only"), ("询问", "Ask"), ("自动", "Auto")];
    for (zh, en_text) in DEFAULTS {
        if name == zh || name == en_text {
            return if en() { en_text } else { zh }.to_string();
        }
    }
    name.to_string()
}

/// 双语版 format!：`t!("中文 {x}", "English {x}", 参数…)`
#[macro_export]
macro_rules! t {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::en() { format!($en $(, $arg)*) } else { format!($zh $(, $arg)*) }
    };
}

/// 双语版 anyhow!
#[macro_export]
macro_rules! tanyhow {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        ::anyhow::anyhow!($crate::t!($zh, $en $(, $arg)*))
    };
}

/// 双语版 bail!
#[macro_export]
macro_rules! tbail {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        return ::core::result::Result::Err($crate::tanyhow!($zh, $en $(, $arg)*).into())
    };
}
