//! 语音输入。
//!
//! Record 键两种用法都支持：按一下开始、再按一下结束；或者按住说话、松手结束。
//! 判断方法：按下就开始录；松开时如果已经按了超过 hold_ms，算按住说话，立即结束；否则继续录，等下一次按下结束。
//!
//! 语音来源两类：
//! - 内部语音转化（基于 SpeakMore 的三种方式）：直出 / 先转文字再整理 / 本机离线转写；
//! - 免费输入法：用户用微信或豆包输入法说出文字，选中后按快捷键（或 Record 键），整理后替换原文。
//!
//! 整理失败或没登录云整理时，写入原始转写文字，不会什么都不写。

pub mod llm;
pub mod prompts;
pub mod recorder;

use crate::config::{NativeProvider, VoiceMethod, VoiceRoute, VoiceSource};
use crate::engine::Core;
use crate::permissions::{self, PermId};
use crate::secrets::{self, Slot};
use anyhow::{anyhow, Result};
use ckp::{LightState, TaskStatus};
use recorder::Recording;
use serde::Serialize;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Idle,
    Recording,
    Processing,
}

#[derive(Default)]
pub struct Voice {
    pub phase: Phase,
    pub rec: Option<Recording>,
    pub started: Option<Instant>,
    pub down_at: Option<Instant>,
    pub ignore_up: bool,
    pub status: TaskStatus,
    pub message: String,
    pub status_until: Option<Instant>,
}

impl Voice {
    pub fn rec_secs(&self) -> u32 {
        match (self.phase, self.started) {
            (Phase::Recording, Some(t)) => t.elapsed().as_secs() as u32,
            _ => 0,
        }
    }
    /// secs 为 0 表示一直显示
    pub fn set_status(&mut self, status: TaskStatus, message: String, secs: u64) {
        self.status = status;
        self.message = message;
        self.status_until = (secs > 0).then(|| Instant::now() + Duration::from_secs(secs));
    }
    pub fn expire(&mut self) {
        if self.phase == Phase::Idle && self.status_until.is_some_and(|t| Instant::now() >= t) {
            self.status = TaskStatus::Idle;
            self.message.clear();
            self.status_until = None;
        }
    }
}

/// 内部语音转化能不能用，不能用时说明原因
pub fn internal_blocker() -> Option<String> {
    if !permissions::check(PermId::Microphone).usable() {
        return Some("没有麦克风权限".into());
    }
    if !permissions::check(PermId::SpeechRecognition).usable() {
        return Some("没有语音识别权限".into());
    }
    None
}

fn show(core: &Core, status: TaskStatus, msg: impl Into<String>, secs: u64) {
    core.st.lock().unwrap().voice.set_status(status, msg.into(), secs);
    core.refresh();
}

fn fail(core: &Core, msg: impl Into<String>) {
    let msg = msg.into();
    {
        let mut st = core.st.lock().unwrap();
        st.voice.phase = Phase::Idle;
        st.voice.rec = None;
        st.voice.set_status(TaskStatus::Error, msg.clone(), 5);
        st.flash = Some((LightState::Error, Instant::now()));
    }
    core.toast("error", msg);
    core.refresh();
}

pub fn on_record(core: Arc<Core>, down: bool) {
    let (source, hold_ms, phase) = {
        let st = core.st.lock().unwrap();
        (st.settings.voice.source, st.settings.voice.hold_ms, st.voice.phase)
    };
    if source == VoiceSource::Ime {
        if down {
            tauri::async_runtime::spawn(ime_polish(core));
        }
        return;
    }
    if down {
        match phase {
            Phase::Idle => start(&core),
            Phase::Recording => {
                core.st.lock().unwrap().voice.ignore_up = true;
                stop(core);
            }
            Phase::Processing => show(&core, TaskStatus::Processing, "上一段还在处理，请稍等", 0),
        }
    } else {
        let should_stop = {
            let mut st = core.st.lock().unwrap();
            if st.voice.ignore_up {
                st.voice.ignore_up = false;
                false
            } else {
                st.voice.phase == Phase::Recording
                    && st.voice.down_at.is_some_and(|t| t.elapsed() >= Duration::from_millis(hold_ms as u64))
            }
        };
        if should_stop {
            stop(core);
        }
    }
}

fn start(core: &Arc<Core>) {
    if let Some(why) = internal_blocker() {
        fail(core, format!("{why}，无法录音"));
        return;
    }
    match Recording::start() {
        Ok(rec) => {
            {
                let mut st = core.st.lock().unwrap();
                st.voice.phase = Phase::Recording;
                st.voice.rec = Some(rec);
                st.voice.started = Some(Instant::now());
                st.voice.down_at = Some(Instant::now());
                st.voice.ignore_up = false;
                st.voice.set_status(TaskStatus::Idle, "松开或再按一下结束".into(), 0);
            }
            core.refresh();
        }
        Err(e) => fail(core, format!("{e}")),
    }
}

pub fn check_timeout(core: &Arc<Core>) {
    let over = {
        let st = core.st.lock().unwrap();
        st.voice.phase == Phase::Recording
            && st.voice.started.is_some_and(|t| t.elapsed() >= Duration::from_secs(st.settings.voice.max_secs as u64))
    };
    if over {
        core.toast("warn", "录音到达时长上限，已自动结束");
        stop(core.clone());
    }
}

fn stop(core: Arc<Core>) {
    let rec = {
        let mut st = core.st.lock().unwrap();
        if st.voice.phase != Phase::Recording {
            return;
        }
        st.voice.phase = Phase::Processing;
        st.voice.set_status(TaskStatus::Processing, "识别整理中…".into(), 0);
        st.voice.rec.take()
    };
    core.refresh();
    let Some(rec) = rec else {
        fail(&core, "录音丢失");
        return;
    };
    tauri::async_runtime::spawn(async move {
        let samples = match tokio::task::spawn_blocking(move || rec.finish()).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => return fail(&core, format!("{e}")),
            Err(e) => return fail(&core, format!("录音线程出错：{e}")),
        };
        process(core, samples).await;
    });
}

/// 处理结果：要写入的文字，以及附带的说明（例如「云整理失败，已写入原文」）
struct Outcome {
    text: String,
    note: Option<String>,
}

async fn polish_or_raw(core: &Core, raw: String) -> Outcome {
    let polish = core.st.lock().unwrap().settings.polish.clone();
    if raw.trim().is_empty() {
        return Outcome { text: raw, note: None };
    }
    if !polish.enabled {
        return Outcome { text: raw, note: Some("云整理已关闭，写入原文".into()) };
    }
    let Some(key) = secrets::get(Slot::Polish) else {
        return Outcome { text: raw, note: Some("未登录云整理，写入原文".into()) };
    };
    show(core, TaskStatus::Processing, "云整理中…", 0);
    match llm::polish(&polish.base_url, &key, &polish.model, &raw).await {
        Ok(t) if !t.trim().is_empty() => Outcome { text: t, note: None },
        Ok(_) => Outcome { text: raw, note: Some("云整理返回空，写入原文".into()) },
        Err(e) => {
            log::warn!("{e}");
            Outcome { text: raw, note: Some(format!("{e}；已写入原文")) }
        }
    }
}

fn need_key(slot: Slot, what: &str) -> Result<String> {
    secrets::get(slot).ok_or_else(|| anyhow!("还没有填写{what}的密钥"))
}

async fn recognize(core: &Core, wav: Vec<u8>) -> Result<Outcome> {
    let v = core.st.lock().unwrap().settings.voice.clone();
    match v.method {
        VoiceMethod::Native => {
            let key = need_key(Slot::Native, "音频模型")?;
            let r = match v.native.provider {
                NativeProvider::Gemini => llm::native_gemini(&v.native.base_url, &key, &v.native.model, &wav).await,
                NativeProvider::OpenaiAudio => llm::native_openai(&v.native.base_url, &key, &v.native.model, &wav).await,
            };
            match r {
                Ok(text) => Ok(Outcome { text, note: None }),
                Err(e) => {
                    // 直出失败时，如果转写服务也配了，退一步转写出原文写进去
                    let Some(asr_key) = secrets::get(Slot::Asr) else { return Err(e) };
                    show(core, TaskStatus::Processing, "直出失败，改用转写…", 0);
                    let raw = llm::transcribe(&v.asr.base_url, &asr_key, &v.asr.model, &v.asr.language, wav).await?;
                    Ok(Outcome { text: raw, note: Some(format!("{e}；已写入原始转写")) })
                }
            }
        }
        VoiceMethod::Hybrid => {
            let key = need_key(Slot::Asr, "转写服务")?;
            let raw = llm::transcribe(&v.asr.base_url, &key, &v.asr.model, &v.asr.language, wav).await?;
            Ok(polish_or_raw(core, raw).await)
        }
        VoiceMethod::Offline => {
            show(core, TaskStatus::Processing, "本机转写中…", 0);
            let raw = llm::offline_whisper(&v.offline.exe_path, &v.offline.model_path, &v.offline.language, wav).await?;
            Ok(polish_or_raw(core, raw).await)
        }
    }
}

async fn process(core: Arc<Core>, samples: Vec<f32>) {
    if samples.len() < (recorder::TARGET_RATE as usize) * 3 / 10 {
        let mut st = core.st.lock().unwrap();
        st.voice.phase = Phase::Idle;
        st.voice.set_status(TaskStatus::Idle, "录音太短，已取消".into(), 3);
        drop(st);
        core.refresh();
        return;
    }
    if recorder::peak(&samples) < 0.004 {
        return fail(&core, "没有录到声音，检查麦克风");
    }
    let wav = recorder::encode_wav(&samples);
    let out = match recognize(&core, wav).await {
        Ok(o) => o,
        Err(e) => return fail(&core, format!("{e}")),
    };
    write(core, out).await;
}

async fn write(core: Arc<Core>, out: Outcome) {
    if out.text.trim().is_empty() {
        return fail(&core, "没有识别到说话内容");
    }
    let route = {
        let st = core.st.lock().unwrap();
        st.active_mode().map(|m| m.voice_route).unwrap_or_default()
    };
    let n = out.text.chars().count();
    let result = match route {
        VoiceRoute::Clipboard => {
            core.input.send(crate::actions::Job::ToClipboard { text: out.text.clone() });
            Ok("已放进剪贴板")
        }
        VoiceRoute::Paste | VoiceRoute::PasteEnter => {
            if !permissions::check(PermId::Accessibility).usable() {
                core.input.send(crate::actions::Job::ToClipboard { text: out.text.clone() });
                Err(anyhow!("没有辅助功能权限，文字已放进剪贴板"))
            } else {
                core.input.paste(out.text.clone(), route == VoiceRoute::PasteEnter).await.map(|_| {
                    if route == VoiceRoute::PasteEnter {
                        "已写入并发送"
                    } else {
                        "已写入"
                    }
                })
            }
        }
    };
    match result {
        Ok(what) => {
            let msg = match &out.note {
                Some(note) => format!("{what} {n} 字 · {note}"),
                None => format!("{what} {n} 字"),
            };
            {
                let mut st = core.st.lock().unwrap();
                st.voice.phase = Phase::Idle;
                st.voice.set_status(TaskStatus::Done, msg.clone(), 4);
                st.flash = Some((LightState::Done, Instant::now()));
            }
            if let Some(note) = out.note {
                core.toast("warn", note);
            }
            let _ = tauri::Emitter::emit(&core.app, "core://voice-result", &out.text);
            core.refresh();
        }
        Err(e) => fail(&core, format!("{e}")),
    }
}

/// 输入法来源：整理选中的文字并替换
pub async fn ime_polish(core: Arc<Core>) {
    {
        let mut st = core.st.lock().unwrap();
        if st.voice.phase != Phase::Idle {
            return;
        }
        st.voice.phase = Phase::Processing;
        st.voice.set_status(TaskStatus::Processing, "读取选中文字…".into(), 0);
    }
    core.refresh();
    if !permissions::check(PermId::Accessibility).usable() {
        return fail(&core, "没有辅助功能权限，无法读取选中文字");
    }
    let raw = match core.input.copy_selection().await {
        Ok(t) => t,
        Err(e) => return fail(&core, format!("{e}")),
    };
    let out = polish_or_raw(&core, raw.clone()).await;
    if out.note.is_some() || out.text == raw {
        // 没有整理成功：原文本来就在光标处，保持不动
        let msg = out.note.unwrap_or_else(|| "内容无需整理".into()).replace("写入原文", "保留原文");
        {
            let mut st = core.st.lock().unwrap();
            st.voice.phase = Phase::Idle;
            st.voice.set_status(TaskStatus::Done, msg.clone(), 4);
        }
        core.toast("warn", msg);
        core.refresh();
        return;
    }
    // 选区还在，粘贴即替换
    let n = out.text.chars().count();
    match core.input.paste(out.text, false).await {
        Ok(()) => {
            {
                let mut st = core.st.lock().unwrap();
                st.voice.phase = Phase::Idle;
                st.voice.set_status(TaskStatus::Done, format!("已整理替换 {n} 字"), 4);
                st.flash = Some((LightState::Done, Instant::now()));
            }
            core.refresh();
        }
        Err(e) => fail(&core, format!("{e}")),
    }
}

/// 界面上显示的语音来源状态
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStatus {
    pub ready: bool,
    pub summary: String,
    pub problems: Vec<String>,
    pub keys: KeyFlags,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyFlags {
    pub native: bool,
    pub asr: bool,
    pub polish: bool,
}

pub fn source_status(core: &Core) -> SourceStatus {
    let s = core.st.lock().unwrap().settings.clone();
    let keys = KeyFlags { native: secrets::has(Slot::Native), asr: secrets::has(Slot::Asr), polish: secrets::has(Slot::Polish) };
    let mut problems = vec![];
    let summary = match s.voice.source {
        VoiceSource::Ime => {
            if !permissions::check(PermId::Accessibility).usable() {
                problems.push("需要辅助功能权限才能读取和替换选中文字".into());
            }
            if !permissions::check(PermId::InputMonitoring).usable() {
                problems.push("需要输入监控权限才能使用整理快捷键".into());
            }
            let app = match s.voice.ime.app {
                crate::config::ImeApp::Wechat => "微信输入法",
                crate::config::ImeApp::Doubao => "豆包输入法",
            };
            format!("{app} · 选中文字后按 {} 或 Record 键整理", s.voice.ime.hotkey)
        }
        VoiceSource::Internal => {
            if let Some(why) = internal_blocker() {
                problems.push(why);
            }
            match s.voice.method {
                VoiceMethod::Native => {
                    if !keys.native {
                        problems.push("还没有填写音频模型的密钥".into());
                    }
                    format!("直出 · {}", s.voice.native.model)
                }
                VoiceMethod::Hybrid => {
                    if !keys.asr {
                        problems.push("还没有填写转写服务的密钥".into());
                    }
                    format!("转写后整理 · {}", s.voice.asr.model)
                }
                VoiceMethod::Offline => {
                    if s.voice.offline.exe_path.trim().is_empty() || s.voice.offline.model_path.trim().is_empty() {
                        problems.push("还没有设置本机转写程序和模型".into());
                    }
                    "本机离线转写 · whisper.cpp".into()
                }
            }
        }
    };
    SourceStatus { ready: problems.is_empty(), summary, problems, keys }
}
