//! 本地存储：草稿配置、已同步配置、软件设置、运行状态，各一个 JSON 文件。

use crate::config::{Config, Settings};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub config: Config,
    /// 每同步一次加一。键盘报上来的版本号和它不同时，重新写一次
    pub rev: u32,
    pub last_sync: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Runtime {
    pub active_mode: String,
    pub model_idx: HashMap<String, usize>,
}

#[derive(Clone)]
pub struct Store {
    dir: PathBuf,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Store { dir }
    }

    fn read<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        let text = std::fs::read_to_string(self.dir.join(name)).ok()?;
        match serde_json::from_str(&text) {
            Ok(v) => Some(v),
            Err(e) => {
                log::warn!("{name} 读取失败，改用默认值：{e}");
                let _ = std::fs::rename(self.dir.join(name), self.dir.join(format!("{name}.broken")));
                None
            }
        }
    }

    /// 先写临时文件再改名，断电也不会留下半个文件
    fn write<T: Serialize>(&self, name: &str, value: &T) {
        let tmp = self.dir.join(format!("{name}.tmp"));
        match serde_json::to_string_pretty(value) {
            Ok(text) => {
                if std::fs::write(&tmp, text).is_ok() {
                    let _ = std::fs::rename(&tmp, self.dir.join(name));
                }
            }
            Err(e) => log::error!("{name} 保存失败：{e}"),
        }
    }

    pub fn load_draft(&self) -> Option<Config> {
        self.read("draft.json")
    }
    pub fn save_draft(&self, c: &Config) {
        self.write("draft.json", c)
    }
    pub fn load_applied(&self) -> Option<Applied> {
        self.read("applied.json")
    }
    pub fn save_applied(&self, a: &Applied) {
        self.write("applied.json", a)
    }
    pub fn load_settings(&self) -> Option<Settings> {
        self.read("settings.json")
    }
    pub fn save_settings(&self, s: &Settings) {
        self.write("settings.json", s)
    }
    pub fn load_runtime(&self) -> Option<Runtime> {
        self.read("runtime.json")
    }
    pub fn save_runtime(&self, r: &Runtime) {
        self.write("runtime.json", r)
    }
    /// 导入的宠物目录：<配置目录>/pets/<id>/
    pub fn pets_dir(&self) -> PathBuf {
        self.dir.join("pets")
    }
}
