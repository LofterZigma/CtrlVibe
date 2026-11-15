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
