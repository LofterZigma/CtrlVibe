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

pub mod apple;
pub mod llm;
pub mod prompts;
pub mod recorder;
pub mod whisper;

use crate::config::{NativeProvider, VoiceMethod, VoiceRoute, VoiceSource};
use crate::engine::Core;
use crate::permissions::{self, PermId};
use crate::secrets::{self, Slot};
use anyhow::Result;
use ckp::{LightState, TaskStatus};
use recorder::Recording;
use serde::Serialize;
use std::sync::Arc;
use std::time::{Duration, Instant};
use crate::i18n::tr;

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

fn show(core: &Core, status: TaskStatus, msg: impl Into<String>, secs: u64) {
    core.st.lock().unwrap().voice.set_status(status, msg.into(), secs);
    core.refresh();
}

fn fail(core: &Core, msg: impl Into<String>) {
    let msg = msg.into();
    core.mic_abort();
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
        ime_shortcut(&core, down);
        return;
    }
    if down {
        match phase {
            Phase::Idle => start(&core),
            Phase::Recording => {
                core.st.lock().unwrap().voice.ignore_up = true;
                stop(core);
            }
            Phase::Processing => show(&core, TaskStatus::Processing, tr("上一段还在处理，请稍等", "Still processing the last one, please wait"), 0),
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
    match Recording::start(core) {
        Ok(rec) => {
            let t0 = Instant::now();
            {
                let mut st = core.st.lock().unwrap();
                st.voice.phase = Phase::Recording;
                st.voice.rec = Some(rec);
                st.voice.started = Some(t0);
                st.voice.down_at = Some(t0);
                st.voice.ignore_up = false;
                st.voice.set_status(TaskStatus::Idle, tr("松开或再按一下结束", "Release or press again to stop").into(), 0);
            }
            core.refresh();
            // 2 秒内一个音频块都没收到：麦克风没权限、被占用，或固件太旧
            let me = core.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(2)).await;
                let silent = {
                    let st = me.st.lock().unwrap();
                    st.voice.phase == Phase::Recording
                        && st.voice.started == Some(t0)
                        && st.voice.rec.as_ref().is_some_and(|r| r.received() == 0)
                };
                if silent {
                    fail(
                        &me,
                        tr(
                            "没有收到音频：请检查系统的麦克风权限，并确认键盘固件是支持 USB 麦克风的版本",
                            "No audio received: check the system microphone permission and that the keyboard firmware supports the USB microphone",
                        ),
                    );
                }
            });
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
        core.toast("warn", tr("录音到达时长上限，已自动结束", "Recording hit the time limit and stopped"));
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
        st.voice.set_status(TaskStatus::Processing, tr("识别整理中…", "Transcribing…").into(), 0);
        st.voice.rec.take()
    };
    core.refresh();
    let Some(rec) = rec else {
        fail(&core, tr("录音丢失", "Recording lost"));
        return;
    };
    tauri::async_runtime::spawn(async move {
        let c = core.clone();
        let samples = match tokio::task::spawn_blocking(move || rec.finish(&c)).await {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => return fail(&core, format!("{e}")),
            Err(e) => return fail(&core, t!("录音线程出错：{e}", "Recording thread error: {e}")),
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
        return Outcome { text: raw, note: Some(tr("云整理已关闭，写入原文", "Cloud polish is off; wrote the original text").into()) };
    }
    let Some(key) = secrets::get(Slot::Polish) else {
        return Outcome { text: raw, note: Some(tr("未登录云整理，写入原文", "Not signed in to cloud polish; wrote the original text").into()) };
    };
    show(core, TaskStatus::Processing, tr("云整理中…", "Polishing…"), 0);
    match llm::polish(&polish.base_url, &key, &polish.model, &raw).await {
        Ok(t) if !t.trim().is_empty() => Outcome { text: t, note: None },
        Ok(_) => Outcome { text: raw, note: Some(tr("云整理返回空，写入原文", "Cloud polish returned nothing; wrote the original text").into()) },
        Err(e) => {
            log::warn!("{e}");
            Outcome { text: raw, note: Some(t!("{e}；已写入原文", "{e}; wrote the original text")) }
        }
    }
}

fn need_key(slot: Slot, what: &str) -> Result<String> {
    secrets::get(slot).ok_or_else(|| tanyhow!("还没有填写{what}的密钥", "No API key set for {what}"))
}

async fn recognize(core: &Core, wav: Vec<u8>, samples: Vec<f32>) -> Result<Outcome> {
    let v = core.st.lock().unwrap().settings.voice.clone();
    match v.method {
        VoiceMethod::Native => {
            let key = need_key(Slot::Native, tr("音频模型", "the audio model"))?;
            let r = match v.native.provider {
                NativeProvider::Gemini => llm::native_gemini(&v.native.base_url, &key, &v.native.model, &wav).await,
                NativeProvider::OpenaiAudio => llm::native_openai(&v.native.base_url, &key, &v.native.model, &wav).await,
            };
            match r {
                Ok(text) => Ok(Outcome { text, note: None }),
                Err(e) => {
                    // 直出失败时，如果转写服务也配了，退一步转写出原文写进去
                    let Some(asr_key) = secrets::get(Slot::Asr) else { return Err(e) };
                    show(core, TaskStatus::Processing, tr("直出失败，改用转写…", "Direct mode failed, transcribing instead…"), 0);
                    let raw = llm::transcribe(&v.asr.base_url, &asr_key, &v.asr.model, &v.asr.language, wav).await?;
                    Ok(Outcome { text: raw, note: Some(t!("{e}；已写入原始转写", "{e}; wrote the raw transcript")) })
                }
            }
        }
        VoiceMethod::Hybrid => {
            let key = need_key(Slot::Asr, tr("转写服务", "the transcription service"))?;
            let raw = llm::transcribe(&v.asr.base_url, &key, &v.asr.model, &v.asr.language, wav).await?;
            Ok(polish_or_raw(core, raw).await)
        }
        VoiceMethod::Offline => {
            show(core, TaskStatus::Processing, tr("本机转写中…", "Transcribing on device…"), 0);
            let model = whisper::resolve(&core.app, &v.offline.model_path)?;
            let raw = llm::offline_whisper(model, v.offline.language.clone(), samples).await?;
            Ok(polish_or_raw(core, raw).await)
        }
        VoiceMethod::Apple => {
            show(core, TaskStatus::Processing, tr("苹果语音识别中…", "Apple speech recognizing…"), 0);
            let raw = apple::recognize(samples, v.offline.language.clone()).await?;
            if raw.trim().is_empty() {
                return Err(tanyhow!("没有识别到文字", "No speech recognized"));
            }
            Ok(polish_or_raw(core, raw).await)
        }
    }
}

async fn process(core: Arc<Core>, samples: Vec<f32>) {
    if samples.len() < (recorder::TARGET_RATE as usize) * 3 / 10 {
        let mut st = core.st.lock().unwrap();
        st.voice.phase = Phase::Idle;
        st.voice.set_status(TaskStatus::Idle, tr("录音太短，已取消", "Recording too short, canceled").into(), 3);
        drop(st);
        core.refresh();
        return;
    }
    if recorder::peak(&samples) < 0.004 {
        return fail(&core, tr("没有录到声音，检查键盘麦克风", "No sound recorded; check the keyboard microphone"));
    }
    let wav = recorder::encode_wav(&samples);
    let out = match recognize(&core, wav, samples).await {
        Ok(o) => o,
        Err(e) => return fail(&core, format!("{e}")),
    };
    write(core, out).await;
}

async fn write(core: Arc<Core>, out: Outcome) {
    if out.text.trim().is_empty() {
        return fail(&core, tr("没有识别到说话内容", "No speech recognized"));
    }
    let (route, send_enter) = {
        let st = core.st.lock().unwrap();
        let route = st.active_mode().map(|m| m.voice_route).unwrap_or_default();
        (route, st.settings.voice.auto_send)
    };
    let n = out.text.chars().count();
    let result = match route {
        VoiceRoute::Clipboard => {
            core.input.send(crate::actions::Job::ToClipboard { text: out.text.clone() });
            Ok(tr("已放进剪贴板", "Copied"))
        }
        VoiceRoute::Paste | VoiceRoute::PasteEnter => {
            if !permissions::check(PermId::Accessibility).usable() {
                core.input.send(crate::actions::Job::ToClipboard { text: out.text.clone() });
                Err(tanyhow!("没有辅助功能权限，文字已放进剪贴板", "No Accessibility access; text copied to clipboard"))
            } else {
                let enter = route == VoiceRoute::PasteEnter && send_enter;
                core.input.paste(out.text.clone(), enter).await.map(|_| {
                    if enter {
                        tr("已写入并发送", "Typed and sent")
                    } else {
                        tr("已写入", "Typed")
                    }
                })
            }
        }
    };
    match result {
        Ok(what) => {
            let msg = match &out.note {
                Some(note) => t!("{what} {n} 字 · {note}", "{what} {n} chars · {note}"),
                None => t!("{what} {n} 字", "{what} {n} chars"),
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

/// 输入法来源下，「保持按住」模式正在按住的快捷键
static IME_HELD: std::sync::Mutex<Option<crate::config::Action>> = std::sync::Mutex::new(None);

/// 输入法来源：按下 Record 键就替用户按一次输入法自己的语音快捷键。
/// 执行一次：按下并松开；保持按住：第一次按 Record 按下不放，下一次按 Record 松开。
fn ime_shortcut(core: &Arc<Core>, down: bool) {
    if !down {
        return;
    }
    let held = IME_HELD.lock().unwrap().take();
    if let Some(a) = held {
        core.input.action_up(&a);
        show(core, TaskStatus::Done, tr("已松开输入法快捷键", "IME shortcut released"), 2);
        return;
    }
    let (action, hold) = {
        let st = core.st.lock().unwrap();
        (st.settings.voice.ime.action.clone(), st.settings.voice.ime.hold)
    };
    if action == crate::config::Action::None {
        core.toast("warn", tr("还没有设置输入法的快捷键", "No IME shortcut is set yet"));
        return;
    }
    if hold {
        if let Err(e) = core.input.action_down(&action) {
            core.toast("error", format!("{e}"));
            return;
        }
        *IME_HELD.lock().unwrap() = Some(action);
        show(core, TaskStatus::Idle, tr("已按住输入法快捷键，再按一次 Record 松开", "IME shortcut held; press Record again to release"), 0);
    } else {
        match core.input.action_tap(&action) {
            Ok(()) => show(core, TaskStatus::Done, tr("已触发输入法快捷键", "IME shortcut sent"), 2),
            Err(e) => core.toast("error", format!("{e}")),
        }
    }
}

/// 设置变化（换来源、换快捷键）时，把还按着的输入法快捷键松开，免得卡键
pub fn ime_release(core: &Arc<Core>) {
    let held = IME_HELD.lock().unwrap().take();
    if let Some(a) = held {
        core.input.action_up(&a);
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
                problems.push(tr("需要辅助功能权限才能替你按下快捷键", "Accessibility access is needed to press the shortcut for you").into());
            }
            if s.voice.ime.action == crate::config::Action::None {
                problems.push(tr("还没有设置输入法的语音快捷键", "No IME voice shortcut is set yet").into());
            }
            let app = match s.voice.ime.app {
                crate::config::ImeApp::Wechat => tr("微信输入法", "WeChat IME"),
                crate::config::ImeApp::Doubao => tr("豆包输入法", "Doubao IME"),
            };
            let key = s.voice.ime.action.describe();
            if s.voice.ime.hold {
                t!("{app} · Record 键 → 按住 {key}，再按一次松开", "{app} · Record holds {key}; press again to release")
            } else {
                t!("{app} · Record 键 → 按一次 {key}", "{app} · Record presses {key} once")
            }
        }
        VoiceSource::Internal => {
            match s.voice.method {
                VoiceMethod::Native => {
                    if !keys.native {
                        problems.push(tr("还没有填写音频模型的密钥", "No API key set for the audio model").into());
                    }
                    t!("直出 · {}", "Direct · {}", s.voice.native.model)
                }
                VoiceMethod::Hybrid => {
                    if !keys.asr {
                        problems.push(tr("还没有填写转写服务的密钥", "No API key set for the transcription service").into());
                    }
                    t!("转写后整理 · {}", "Transcribe + polish · {}", s.voice.asr.model)
                }
                VoiceMethod::Offline => {
                    if let Err(e) = whisper::resolve(&core.app, &s.voice.offline.model_path) {
                        problems.push(e.to_string());
                    }
                    tr("本机离线转写 · whisper.cpp", "On-device · whisper.cpp").into()
                }
                VoiceMethod::Apple => {
                    if !cfg!(target_os = "macos") {
                        problems.push(tr("苹果语音识别只能在 macOS 上使用", "Apple speech recognition is only available on macOS").into());
                    } else {
                        if apple::auth(false) == 1 {
                            problems.push(tr("语音识别权限被拒绝，请在「系统设置 → 隐私与安全性 → 语音识别」里允许", "Speech Recognition is denied; allow it in System Settings → Privacy & Security").into());
                        }
                        if apple::on_device(&s.voice.offline.language) == Some(false) {
                            problems.push(tr("本机没有该语言的离线识别模型，请在「系统设置 → 键盘 → 听写」里下载", "No on-device model for this language; download it in System Settings → Keyboard → Dictation").into());
                        }
                    }
                    tr("苹果语音识别 · 本机", "Apple speech · on device").into()
                }
            }
        }
    };
    SourceStatus { ready: problems.is_empty(), summary, problems, keys }
}
