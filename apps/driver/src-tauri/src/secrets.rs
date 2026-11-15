//! 模型密钥存在系统钥匙串里（Windows 凭据管理器 / macOS 钥匙串），不写进配置文件，也不导出。

use anyhow::Result;
use serde::{Deserialize, Serialize};

const SERVICE: &str = "com.ctrlvibe.driver";

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Slot {
    /// 直出方式的音频模型
    Native,
    /// 转写服务
    Asr,
    /// 云整理（账号）
    Polish,
}

impl Slot {
    fn user(self) -> &'static str {
        match self {
            Slot::Native => "native-model",
            Slot::Asr => "asr",
            Slot::Polish => "polish",
        }
    }
}

fn entry(slot: Slot) -> Result<keyring::Entry> {
    keyring::Entry::new(SERVICE, slot.user()).map_err(|e| tanyhow!("打不开系统钥匙串：{e}", "Cannot open the system keychain: {e}"))
}

pub fn get(slot: Slot) -> Option<String> {
    entry(slot).ok()?.get_password().ok().filter(|s| !s.is_empty())
}

pub fn set(slot: Slot, value: &str) -> Result<()> {
    let value = value.trim();
    if value.is_empty() {
        return clear(slot);
    }
    if value.len() > 512 || value.chars().any(char::is_control) {
        return Err(tanyhow!("密钥格式不对", "Invalid key format"));
    }
    entry(slot)?.set_password(value).map_err(|e| tanyhow!("密钥保存失败：{e}", "Failed to save the key: {e}"))
}

pub fn clear(slot: Slot) -> Result<()> {
    match entry(slot)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(tanyhow!("删除密钥失败：{e}", "Failed to delete the key: {e}")),
    }
}

pub fn has(slot: Slot) -> bool {
    get(slot).is_some()
}
