//! 驱动核心：持有键盘连接，处理键盘事件，决定屏幕和灯效该显示什么。
//!
//! 界面关闭（窗口隐藏）不影响这里，键盘照常可用。界面点「编辑配置」时进入 [`Control::Editing`]：
//! 键盘事件只交给界面用来定位部件，不执行动作；退出编辑后归还给后台。

use crate::actions::Input;
use crate::config::{Action, Config, KnobRotate, Settings};
use crate::permissions::{self, PermId};
use crate::store::{Applied, Runtime, Store};
use crate::voice::{Phase, Voice};
use ckp::{Battery, DeviceMsg, HostMsg, LightCmd, LightState, Link, ScreenFrame, TaskStatus};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot, Notify};
use crate::i18n::tr;

/// 键盘端宠物的尺寸，必须和固件 ckp_link.h 里的 PET_W / PET_H 一致
/// 总共要覆盖的槽数，等于固件 PET_TOTAL_FRAMES
const PET_TOTAL_SLOTS: usize = 73;
const PET_W: u32 = 76;
const PET_H: u32 = 76;
/// 每块负载：7 字节头（slot 2 + seq 4 + flag 1）+ 53 字节数据
const PET_HDR: usize = 7;
const PET_CHUNK: usize = 53;
const PET_FLAG_LAST: u8 = 0x80;
const PET_FRAME_BYTES: usize = 76 * 76 * 2; // 11552

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Control {
    /// 后台持有键盘，按键照常执行
    Background,
    /// 界面临时接管：按键只用来在界面上定位，不执行
    Editing,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum KnobLevel {
    Tool,
    Model,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub device_id: String,
    pub model: String,
    pub fw: String,
    pub hw: String,
    pub config_rev: u32,
    pub connected_at: String,
}

pub struct State {
    pub draft: Config,
    pub applied: Applied,
    pub settings: Settings,
    pub runtime: Runtime,
    pub link: Option<Link>,
    pub device: Option<DeviceInfo>,
    pub battery: Battery,
    pub switch_pos: u8,
    pub knob_level: KnobLevel,
    pub knob_touched: Instant,
    pub control: Control,
    pub voice: Voice,
    /// 完成、错误这类一闪而过的灯效
    pub flash: Option<(LightState, Instant)>,
    pub held: HashMap<u8, Action>,
    /// 按下后还在等待判定是否组成组合键的键位
    pub chord_pending: Vec<u8>,
    /// 判定窗口的代数，旧的定时器据此作废
    pub chord_gen: u64,
    /// 正在按住的组合键（键位, 动作）
    pub chord_held: Option<(Vec<u8>, Action)>,
    /// 已被组合键吃掉的键位，松开时不再当单键处理
    pub chord_suppressed: std::collections::HashSet<u8>,
    /// 正在生效的「层」：组合键按住期间，then 里的键改执行对应动作
    pub chord_layer: Option<(Vec<u8>, Vec<crate::config::ChordThen>)>,
    pub last_frame: Option<ScreenFrame>,
    pub last_light: Option<LightCmd>,
    /// 灯条最近一次「有动静」的时刻，用来计算定时熄灭
    pub light_since: Instant,
    /// 上次刷新时的操作特征（拨杆、模式、连接、旋钮、按住的键）；变了就算有动静
    pub light_wake: (u8, String, bool, Instant, usize),
    /// 已经发给键盘的自定义图标编号；连接重建或强制刷新时清空，会重发
    pub icon_sent: Option<u32>,
    pub device_rev_ok: bool,
}

impl State {
    pub fn active_mode(&self) -> Option<&crate::config::Mode> {
        let c = &self.applied.config;
        c.mode(&self.runtime.active_mode).or(c.modes.first())
    }
    pub fn model_index(&self) -> usize {
        let Some(m) = self.active_mode() else { return 0 };
        self.runtime.model_idx.get(&m.id).copied().unwrap_or(0).min(m.models.len().saturating_sub(1))
    }
    pub fn unsynced(&self) -> usize {
        self.draft.diff_count(&self.applied.config)
    }
    /// 清掉所有按住状态，返回需要补发松开的动作
    pub fn release_all(&mut self) -> Vec<Action> {
        let mut v: Vec<Action> = self.held.drain().map(|(_, a)| a).collect();
        if let Some((_, a)) = self.chord_held.take() {
            v.push(a);
        }
        self.chord_pending.clear();
        self.chord_suppressed.clear();
        self.chord_layer = None;
        self.chord_gen += 1;
        v
    }
}

pub struct LinkHandle {
    pub link: Link,
    /// 设备标识：usb:COM16、ble:<外设 id>、sim:usb、sim:ble
    pub key: String,
    pub id: u64,
    pub tx: mpsc::UnboundedSender<Vec<u8>>,
    pub tasks: Vec<tauri::async_runtime::JoinHandle<()>>,
}

pub struct Core {
    pub app: AppHandle,
    pub input: Input,
    pub store: Store,
    pub st: Mutex<State>,
    pub conn: Mutex<Option<LinkHandle>>,
    /// 用户在设备列表里指定要连的设备；None 表示自动选（USB 优先）
    pub target: Mutex<Option<String>>,
    pub wake: Notify,
    seq: AtomicU32,
    pub conn_ids: AtomicU64,
    /// 正在刷固件：设备循环暂停探测 USB，把串口让给 esptool
    pub flashing: AtomicBool,
    /// 宠物推送正在进行：ticker 里的重入检查，防止并发推送互相覆盖
    pet_pushing: AtomicBool,
    /// 录音中：键盘上报的音频块交给它
    mic: Mutex<Option<Arc<crate::voice::recorder::Sink>>>,
    /// 推送失败过的 (连接, 宠物)：不再自动重试，避免失败循环刷提示；
    /// 换宠物或重连后重新尝试
    pet_failed: Mutex<Option<(u64, String)>>,
    /// 已经给当前连接推送过的宠物 id；换了连接或换了宠物要重推
    pet_sent: Mutex<Option<(u64, String)>>,
    pending: Mutex<HashMap<u32, oneshot::Sender<Result<(), String>>>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub link: Option<Link>,
    pub device: Option<DeviceInfo>,
    pub battery: Battery,
    pub switch_pos: u8,
    pub switch_name: String,
    pub active_mode: String,
    pub active_model: String,
    pub knob_level: KnobLevel,
    pub control: Control,
    pub voice_phase: Phase,
    pub voice_status: TaskStatus,
    pub voice_message: String,
    pub rec_secs: u32,
    pub unsynced: usize,
    pub applied_rev: u32,
    pub last_sync: Option<String>,
    pub device_rev_ok: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Toast {
    pub kind: &'static str,
    pub text: String,
}

pub fn now_string() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

impl Core {
    pub fn new(app: AppHandle, store: Store) -> Arc<Self> {
        let mut draft = store.load_draft().unwrap_or_default();
        draft.normalize();
        let mut applied = store.load_applied().unwrap_or_else(|| Applied { config: draft.clone(), rev: 1, last_sync: None });
        applied.config.normalize();
        applied.rev = applied.rev.max(1);
        let mut settings = store.load_settings().unwrap_or_default();
        settings.normalize();
        let runtime = store.load_runtime().unwrap_or_default();
        store.save_draft(&draft);
        store.save_applied(&applied);
        let st = State {
            draft,
            applied,
            settings,
            runtime,
            link: None,
            device: None,
            battery: Battery::default(),
            switch_pos: 1,
            knob_level: KnobLevel::Tool,
            knob_touched: Instant::now(),
            control: Control::Background,
            voice: Voice::default(),
            flash: None,
            held: HashMap::new(),
            chord_pending: Vec::new(),
            chord_gen: 0,
            chord_held: None,
            chord_suppressed: std::collections::HashSet::new(),
            chord_layer: None,
            last_frame: None,
            last_light: None,
            light_since: Instant::now(),
            light_wake: (0, String::new(), false, Instant::now(), 0),
            icon_sent: None,
            device_rev_ok: false,
        };
        Arc::new(Core {
            app,
            input: Input::start(),
            store,
            st: Mutex::new(st),
            conn: Mutex::new(None),
            target: Mutex::new(None),
            wake: Notify::new(),
            seq: AtomicU32::new(1),
            conn_ids: AtomicU64::new(1),
            flashing: AtomicBool::new(false),
            pet_pushing: AtomicBool::new(false),
            mic: Mutex::new(None),
            pet_failed: Mutex::new(None),
            pet_sent: Mutex::new(None),
            pending: Mutex::new(HashMap::new()),
        })
    }

    pub fn next_seq(&self) -> u32 {
        self.seq.fetch_add(1, Ordering::Relaxed)
    }

    // ———————————————————— 发给键盘 ————————————————————

    /// 发一条消息：超过 60 字节的会自动分成多帧
    pub fn send(&self, msg: &HostMsg) -> bool {
        let frames = ckp::frame::encode(msg);
        match self.conn.lock().unwrap().as_ref() {
            Some(h) => frames.into_iter().all(|f| h.tx.send(f).is_ok()),
            None => false,
        }
    }

    /// 发一条要等应答的报文
    pub async fn request(&self, seq: u32, msg: HostMsg, timeout: Duration) -> Result<(), String> {
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(seq, tx);
        if !self.send(&msg) {
            self.pending.lock().unwrap().remove(&seq);
            return Err(tr("键盘未连接", "Keyboard not connected").into());
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(r)) => r,
            _ => {
                self.pending.lock().unwrap().remove(&seq);
                Err(tr("键盘没有应答", "Keyboard did not respond").into())
            }
        }
    }

    // ———————————————————— 键盘麦克风 ————————————————————

    /// 打开键盘麦克风，返回接收音频的缓冲
    pub fn mic_begin(&self) -> Result<Arc<crate::voice::recorder::Sink>, String> {
        let sink = Arc::new(crate::voice::recorder::Sink::default());
        *self.mic.lock().unwrap() = Some(sink.clone());
        if !self.send(&HostMsg::Mic { on: true }) {
            *self.mic.lock().unwrap() = None;
            return Err(tr("键盘未连接，无法录音", "Keyboard not connected; cannot record").into());
        }
        Ok(sink)
    }

    /// 让键盘停止采集（缓冲里剩下的还会发过来）
    pub fn mic_end(&self) {
        self.send(&HostMsg::Mic { on: false });
    }

    /// 不再接收音频
    pub fn mic_release(&self) {
        *self.mic.lock().unwrap() = None;
    }

    /// 出错时收尾：关掉键盘麦克风并丢弃缓冲
    pub fn mic_abort(&self) {
        self.mic_end();
        self.mic_release();
    }

    /// 键盘上报的一块音频
    pub fn on_audio(&self, pcm: &[u8]) {
        let sink = self.mic.lock().unwrap().clone();
        if let Some(s) = sink {
            s.push(pcm);
        }
    }

    // ———————————————————— 发给界面 ————————————————————

    pub fn toast(&self, kind: &'static str, text: impl Into<String>) {
        let _ = self.app.emit("core://toast", Toast { kind, text: text.into() });
    }

    pub fn view(&self) -> View {
        let st = self.st.lock().unwrap();
        let mode = st.active_mode();
        View {
            link: st.link,
            device: st.device.clone(),
            battery: st.battery,
            switch_pos: st.switch_pos,
            switch_name: mode.and_then(|m| m.switch.get(st.switch_pos as usize)).map(|s| crate::i18n::switch_label(&s.name)).unwrap_or_default(),
            active_mode: mode.map(|m| m.id.clone()).unwrap_or_default(),
            active_model: mode.and_then(|m| m.models.get(st.model_index())).map(|m| m.name.clone()).unwrap_or_default(),
            knob_level: st.knob_level,
            control: st.control,
            voice_phase: st.voice.phase,
            voice_status: st.voice.status,
            voice_message: st.voice.message.clone(),
            rec_secs: st.voice.rec_secs(),
            unsynced: st.unsynced(),
            applied_rev: st.applied.rev,
            last_sync: st.applied.last_sync.clone(),
            device_rev_ok: st.device_rev_ok,
        }
    }

    pub fn emit_state(&self) {
        let _ = self.app.emit("core://state", self.view());
    }

    // ———————————————————— 屏幕与灯效 ————————————————————

    fn compose(st: &State) -> (Option<ScreenFrame>, Option<LightCmd>) {
        let Some(link) = st.link else { return (None, None) };
        let cfg = &st.applied.config;
        let mode = st.active_mode();
        let pos = mode.and_then(|m| m.switch.get(st.switch_pos as usize));
        let time = if cfg.screen.clock24h {
            chrono::Local::now().format("%H:%M").to_string()
        } else {
            chrono::Local::now().format("%I:%M %p").to_string()
        };
        let editing = st.control == Control::Editing;
        let custom = mode.filter(|m| m.logo == ckp::Logo::Custom).and_then(|m| crate::config::icon_bytes(&m.icon));
        // 空闲且没有别的提示时，最下面一行按模板显示；选了剩余额度就附带进度条
        let idle_line = !editing && st.voice.message.is_empty() && st.voice.status == TaskStatus::Idle && st.voice.phase == Phase::Idle;
        let bars = if idle_line { crate::usage::bars(&cfg.screen) } else { Vec::new() };
        let frame = ScreenFrame {
            top: ckp::ScreenTop { link: Some(link), battery: st.battery.level, charging: st.battery.charging, time },
            mid: ckp::ScreenMid {
                tool: mode.map(|m| m.name.clone()).unwrap_or_default(),
                model: mode.and_then(|m| m.models.get(st.model_index())).map(|m| m.name.clone()).unwrap_or_default(),
                perm: pos.map(|p| crate::i18n::switch_label(&p.name)).unwrap_or_default(),
                perm_color: pos.map(|p| p.color.clone()).unwrap_or_default(),
                model_select: st.knob_level == KnobLevel::Model,
                logo: if custom.is_some() { ckp::Logo::Custom } else if mode.is_some_and(|m| m.logo == ckp::Logo::None) { ckp::Logo::None } else { ckp::Logo::Builtin },
                icon_id: custom.as_ref().map(|r| crate::config::icon_id(r)).unwrap_or(0),
                icon: if custom.is_some() { mode.map(|m| m.icon.clone()).unwrap_or_default() } else { String::new() },
            },
            bottom: ckp::ScreenBottom {
                rec: if st.voice.phase == Phase::Recording { ckp::RecState::Recording } else { ckp::RecState::Idle },
                rec_secs: st.voice.rec_secs(),
                status: st.voice.status,
                message: if editing && st.voice.status == TaskStatus::Idle {
                    tr("界面编辑中 · 按键不执行", "Editing · keys paused").into()
                } else if idle_line {
                    // 按设置的模板显示（Record 模板返回空，键盘显示「Record 待命」）
                    crate::usage::line(&cfg.screen)
                } else {
                    st.voice.message.clone()
                },
                bar_a: bars.first().map(|b| b.0.clone()).unwrap_or_default(),
                bar_a_pct: bars.first().map_or(0, |b| b.1),
                bar_b: bars.get(1).map(|b| b.0.clone()).unwrap_or_default(),
                bar_b_pct: bars.get(1).map_or(0, |b| b.1),
            },
            brightness: cfg.screen.brightness,
            lang: tr("zh", "en").into(),
        };

        let lights = &cfg.lights;
        let now = Instant::now();
        let flash = st.flash.filter(|(s, at)| {
            let keep = if *s == LightState::Error { 3 } else { 2 };
            now.duration_since(*at) < Duration::from_secs(keep)
        });
        let low = !st.battery.charging && st.battery.level <= lights.low_battery_at;
        let state = match st.voice.phase {
            Phase::Recording => LightState::Recording,
            Phase::Processing => LightState::Processing,
            Phase::Idle => match flash {
                Some((s, _)) => s,
                None if low => LightState::LowBattery,
                None => LightState::Idle,
            },
        };
        let style = lights.style(state);
        let color = if state == LightState::Idle && lights.idle_uses_switch_color {
            pos.map(|p| p.color.clone()).unwrap_or_else(|| style.color.clone())
        } else {
            style.color.clone()
        };
        // 定时熄灭：只在空闲状态下生效，录音、处理中、完成、报错、低电照常亮
        let off = state == LightState::Idle
            && lights.auto_off_min > 0
            && now.duration_since(st.light_since) >= Duration::from_secs(lights.auto_off_min as u64 * 60);
        let effect = if off { ckp::LightEffect::Off } else { style.effect };
        let light = LightCmd { state, color, effect, brightness: lights.brightness };
        (Some(frame), Some(light))
    }

    /// 自定义宠物：选中的宠物还没推给当前连接就推一次。
    /// 整套帧要发几分钟，放到后台任务里做，不阻塞界面刷新。
    fn send_pet_if_needed(self: &Arc<Self>) {
        let (pet_id, conn_id) = {
            let st = self.st.lock().unwrap();
            let conn = self.conn.lock().unwrap().as_ref().map(|h| h.id);
            (st.draft.screen.pet_id.clone(), conn)
        };
        let Some(conn_id) = conn_id else { return };
        if pet_id.is_empty() {
            return;
        }
        if self.pet_sent.lock().unwrap().as_ref() == Some(&(conn_id, pet_id.clone())) {
            return;
        }
        // 已经在推送中，不重入
        if self.pet_pushing.load(Ordering::Acquire) {
            return;
        }
        // 同一连接上失败过的宠物不再自动重试，避免失败循环
        if self.pet_failed.lock().unwrap().as_ref() == Some(&(conn_id, pet_id.clone())) {
            return;
        }
        let core = self.clone();
        let dir = self.store.pets_dir();
        tauri::async_runtime::spawn(async move {
            core.push_pet(dir, pet_id, conn_id).await;
        });
    }

    /// 把宠物的每一帧拆成小块发出去，始终覆盖全部 PET_TOTAL_SLOTS 个槽。
    /// 实际帧数不足时补零帧，确保旧宠物的多余帧被清掉。
    async fn push_pet(&self, dir: std::path::PathBuf, pet_id: String, conn_id: u64) {
        // 占住推送位：推送期间 ticker 不再启动新任务
        if self.pet_pushing.swap(true, Ordering::AcqRel) {
            return;
        }
        let frames = match tauri::async_runtime::spawn_blocking({
            let id = pet_id.clone();
            move || crate::pet::device_frames(&dir, &id, PET_W, PET_H)
        })
        .await
        {
            Ok(Ok(f)) if !f.is_empty() => f,
            Ok(Ok(_)) => {
                self.toast("error", tr("宠物帧为空，请重新导入宠物", "Pet has no frames; reimport it"));
                self.pet_pushing.store(false, Ordering::Release);
                return;
            }
            Ok(Err(e)) => {
                self.toast("error", format!("{}: {e:#}", tr("宠物读取失败", "Failed to read pet")));
                self.pet_pushing.store(false, Ordering::Release);
                return;
            }
            Err(e) => {
                self.toast("error", format!("{}: {e}", tr("宠物任务崩溃", "Pet task panicked")));
                self.pet_pushing.store(false, Ordering::Release);
                return;
            }
        };
        let zero_frame = vec![0u8; PET_FRAME_BYTES];
        let total = PET_TOTAL_SLOTS;
        for slot in 0..total {
            let tx = match self.conn.lock().unwrap().as_ref() {
                Some(h) if h.id == conn_id => h.tx.clone(),
                _ => {
                    self.pet_pushing.store(false, Ordering::Release);
                    return;
                }
            };
            let _ = self.app.emit("core://pet-upload-progress", serde_json::json!({
                "done": slot, "total": total
            }));
            let bytes: &[u8] = frames.get(slot).map(|v| v.as_slice()).unwrap_or(&zero_frame);
            let chunks: Vec<&[u8]> = bytes.chunks(PET_CHUNK).collect();
            let seq = self.next_seq();
            let n = chunks.len();
            let (ack_tx, ack_rx) = oneshot::channel();
            self.pending.lock().unwrap().insert(seq, ack_tx);
            for (i, chunk) in chunks.iter().enumerate() {
                let last = i + 1 == n;
                let mut p = Vec::with_capacity(PET_HDR + chunk.len());
                p.extend_from_slice(&(slot as u16).to_le_bytes());
                p.extend_from_slice(&seq.to_le_bytes());
                p.push(if last { PET_FLAG_LAST } else { 0 });
                p.extend_from_slice(chunk);
                if tx.send(ckp::frame::raw_frame(0x46, &p)).is_err() {
                    self.pending.lock().unwrap().remove(&seq);
                    self.pet_pushing.store(false, Ordering::Release);
                    return;
                }
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            // 等键盘写完 SPIFFS 后回 ack（最多 8 秒）
            match tokio::time::timeout(Duration::from_secs(8), ack_rx).await {
                Ok(Ok(Ok(()))) => {
                    if slot % 10 == 0 {
                        log::info!("pet: slot {slot}/{total} acked");
                    }
                }
                Ok(Ok(Err(e))) => {
                    log::warn!("pet: slot {slot} rejected: {e}");
                    self.pending.lock().unwrap().remove(&seq);
                    *self.pet_failed.lock().unwrap() = Some((conn_id, pet_id.clone()));
                    self.toast("error", t!("第 {slot} 帧被键盘拒绝：{e}", "Frame {slot} rejected: {e}"));
                    self.pet_pushing.store(false, Ordering::Release);
                    return;
                }
                _ => {
                    log::warn!("pet: slot {slot} ack timeout (seq {seq})");
                    self.pending.lock().unwrap().remove(&seq);
                    *self.pet_failed.lock().unwrap() = Some((conn_id, pet_id.clone()));
                    self.toast("error", t!("第 {slot} 帧没有应答，推送中止", "No ack for frame {slot}; upload stopped"));
                    self.pet_pushing.store(false, Ordering::Release);
                    return;
                }
            }
        }
        // 完成
        let _ = self.app.emit("core://pet-upload-progress", serde_json::json!({
            "done": total, "total": total
        }));
        *self.pet_sent.lock().unwrap() = Some((conn_id, pet_id));
        self.pet_pushing.store(false, Ordering::Release);
    }

    /// 自定义图标键盘还没有的话先发过去，再发引用它的屏幕帧
    fn send_icon_if_needed(&self, f: &ScreenFrame) {
        let id = f.mid.icon_id;
        if id == 0 || f.mid.icon.is_empty() {
            return;
        }
        if self.st.lock().unwrap().icon_sent == Some(id) {
            return;
        }
        let msg = HostMsg::Icon { seq: self.next_seq(), id, w: ckp::ICON_SIDE as u8, h: ckp::ICON_SIDE as u8, data: f.mid.icon.clone() };
        if self.send(&msg) {
            self.st.lock().unwrap().icon_sent = Some(id);
        }
    }
    /// 状态有变化后调用：内容和上次不同才下发
    pub fn refresh(&self) {
        self.refresh_inner(false)
    }

    pub fn refresh_force(&self) {
        self.refresh_inner(true)
    }

    fn refresh_inner(&self, force: bool) {
        let (frame, light, frame_changed, light_changed) = {
            let mut st = self.st.lock().unwrap();
            st.voice.expire();
            if st.knob_level == KnobLevel::Model && st.knob_touched.elapsed() > Duration::from_secs(10) {
                st.knob_level = KnobLevel::Tool;
            }
            // 有操作或灯条不在空闲状态，就重新开始计时
            let wake = (st.switch_pos, st.runtime.active_mode.clone(), st.link.is_some(), st.knob_touched, st.held.len());
            let busy = st.last_light.as_ref().map_or(false, |l| l.state != LightState::Idle);
            if wake != st.light_wake || busy {
                st.light_wake = wake;
                st.light_since = Instant::now();
            }
            let (frame, light) = Self::compose(&st);
            let fc = force || frame != st.last_frame;
            let lc = force || light != st.last_light;
            st.last_frame = frame.clone();
            st.last_light = light.clone();
            (frame, light, fc, lc)
        };
        if frame_changed {
            if let Some(f) = &frame {
                self.send_icon_if_needed(f);
                // 图片本身只给界面用，键盘靠 iconId 去找之前收到的那张
                let mut for_device = f.clone();
                for_device.mid.icon.clear();
                self.send(&HostMsg::Screen { seq: self.next_seq(), frame: for_device });
            }
            let _ = self.app.emit("core://screen", frame);
        }
        if light_changed {
            if let Some(l) = &light {
                self.send(&HostMsg::Light { seq: self.next_seq(), light: l.clone() });
            }
            let _ = self.app.emit("core://light", light);
        }
        if frame_changed || light_changed {
            self.emit_state();
        }
    }

    /// 动作执行出错：屏幕底部提示、灯闪红
    pub fn action_error(&self, msg: String) {
        log::warn!("{msg}");
        {
            let mut st = self.st.lock().unwrap();
            st.voice.set_status(TaskStatus::Error, msg.clone(), 4);
            st.flash = Some((LightState::Error, Instant::now()));
        }
        self.toast("error", msg);
        self.refresh();
    }

    // ———————————————————— 连接 ————————————————————

    pub fn link_up(self: &Arc<Self>, handle: LinkHandle) {
        let old = self.conn.lock().unwrap().replace(handle);
        if let Some(old) = old {
            for t in old.tasks {
                t.abort();
            }
        }
        self.send(&HostMsg::Hello { proto: ckp::PROTO_VERSION, host: host_name() });
    }

    /// 某条连接断了。id 对不上说明已经换成别的连接，不处理
    pub fn link_down(&self, id: u64) {
        let was = {
            let mut c = self.conn.lock().unwrap();
            match c.as_ref() {
                Some(h) if h.id == id => c.take(),
                _ => None,
            }
        };
        let Some(h) = was else { return };
        for t in h.tasks {
            t.abort();
        }
        let released: Vec<Action> = {
            let mut st = self.st.lock().unwrap();
            st.link = None;
            st.device_rev_ok = false;
            st.knob_level = KnobLevel::Tool;
            st.release_all()
        };
        // 断线时还按着的键要松开，免得卡住
        for a in released {
            self.input.action_up(&a);
        }
        self.toast("warn", t!("键盘已断开（{}）", "Keyboard disconnected ({})", h.link.label()));
        self.refresh();
        self.emit_state();
        self.wake.notify_one();
    }

    pub fn current_link(&self) -> Option<Link> {
        self.conn.lock().unwrap().as_ref().map(|h| h.link)
    }

    pub fn current_key(&self) -> Option<String> {
        self.conn.lock().unwrap().as_ref().map(|h| h.key.clone())
    }

    pub fn disconnect(&self) {
        let id = self.conn.lock().unwrap().as_ref().map(|h| h.id);
        if let Some(id) = id {
            self.link_down(id);
        }
    }

    // ———————————————————— 键盘事件 ————————————————————

    pub fn on_device(self: &Arc<Self>, link: Link, msg: DeviceMsg) {
        match msg {
            DeviceMsg::Hello { device_id, model, fw, hw, battery, switch_pos, config_rev, .. } => {
                let need_write = {
                    let mut st = self.st.lock().unwrap();
                    st.link = Some(link);
                    st.icon_sent = None;
                    st.battery = battery;
                    st.switch_pos = switch_pos.min(2);
                    st.device = Some(DeviceInfo { device_id, model: model.clone(), fw, hw, config_rev, connected_at: now_string() });
                    st.device_rev_ok = config_rev == st.applied.rev;
                    !st.device_rev_ok
                };
                self.toast("ok", t!("{model} 已通过{}连接", "{model} connected via {}", link.label()));
                if need_write {
                    // 键盘里存的配置不是当前生效的那份（新键盘或换了电脑），把生效的配置写回去
                    let me = self.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = me.write_applied().await;
                    });
                }
                self.refresh_force();
                self.emit_state();
                // 每次连上键盘都确认一遍宠物帧是否已到位（换了宠物或换了键盘都要重推）
                self.send_pet_if_needed();
            }
            DeviceMsg::Ack { seq, ok, error } => {
                if let Some(tx) = self.pending.lock().unwrap().remove(&seq) {
                    let _ = tx.send(if ok { Ok(()) } else { Err(error.unwrap_or_else(|| tr("键盘拒绝", "Keyboard rejected it").into())) });
                }
            }
            DeviceMsg::Pong { .. } => {}
            DeviceMsg::Battery { level, charging } => {
                self.st.lock().unwrap().battery = Battery { level: level.min(100), charging };
                self.refresh();
                self.emit_state();
            }
            input => self.on_input(input),
        }
    }

    fn on_input(self: &Arc<Self>, ev: DeviceMsg) {
        let _ = self.app.emit("core://input", &ev);
        let editing = self.st.lock().unwrap().control == Control::Editing;
        match ev {
            DeviceMsg::Switch { pos } => {
                let actions = {
                    let mut st = self.st.lock().unwrap();
                    let prev = st.switch_pos;
                    st.switch_pos = pos.min(2);
                    let cur = st.switch_pos;
                    let is_claude = st.active_mode().is_some_and(|m| m.id == "claude-code");
                    let mut acts = st.active_mode().and_then(|m| m.switch.get(cur as usize)).map(|p| p.actions.clone()).unwrap_or_default();
                    // Claude Code 的权限模式只能用 Shift+Tab 循环切换（询问→自动→只读→询问），
                    // 所以按“上一挡到这一挡”的步数发送对应次数。挡位自己配了动作时以配置为准。
                    if is_claude && acts.is_empty() {
                        for _ in 0..((cur + 3 - prev) % 3) {
                            acts.push(crate::config::Action::combo(&[crate::config::Mod::Shift], "tab"));
                        }
                    }
                    acts
                };
                if !editing && self.can_inject() {
                    let me = self.clone();
                    tauri::async_runtime::spawn(async move {
                        for a in actions {
                            if let Err(e) = me.input.action_tap(&a) {
                                me.action_error(t!("拨杆动作失败：{e}", "Switch action failed: {e}"));
                            }
                            tokio::time::sleep(Duration::from_millis(80)).await;
                        }
                    });
                }
                self.refresh();
            }
            _ if editing => {}
            DeviceMsg::Key { id, down } => self.on_key(id, down),
            DeviceMsg::Record { down } => crate::voice::on_record(self.clone(), down),
            DeviceMsg::Knob { delta } => self.on_knob(delta),
            DeviceMsg::KnobPress { down } => {
                if down {
                    self.on_knob_press();
                }
            }
            _ => {}
        }
    }

    /// 模拟按键、写入文字需要的权限（macOS 辅助功能）
    pub fn can_inject(&self) -> bool {
        if permissions::check(PermId::Accessibility).usable() {
            true
        } else {
            self.action_error(tr("没有辅助功能权限，按键映射和文字写入不可用", "No Accessibility access; key mapping and typing are unavailable").into());
            false
        }
    }

    /// 按下单个键：执行它自己的动作并记为按住
    fn press_single(self: &Arc<Self>, id: u8, action: Action) {
        if action == Action::None || !self.can_inject() {
            return;
        }
        match self.input.action_down(&action) {
            Ok(()) => {
                self.st.lock().unwrap().held.insert(id, action);
            }
            Err(e) => self.action_error(format!("K{}：{e}", id + 1)),
        }
    }

    /// 判定窗口到期：还没凑成组合键的键位，各自按单键处理
    fn flush_chord_pending(self: &Arc<Self>, gen: u64) {
        let items: Vec<(u8, Action)> = {
            let mut st = self.st.lock().unwrap();
            if st.chord_gen != gen {
                return;
            }
            let keys = std::mem::take(&mut st.chord_pending);
            keys.into_iter()
                .filter_map(|k| st.active_mode().and_then(|m| m.keys.get(k as usize)).map(|b| (k, b.action.clone())))
                .collect()
        };
        for (k, a) in items {
            self.press_single(k, a);
        }
    }

    fn on_key(self: &Arc<Self>, id: u8, down: bool) {
        /// 同时按下的判定窗口：窗口内凑齐某个组合就触发组合，否则按单键处理
        const CHORD_WINDOW_MS: u64 = 60;
        if down {
            enum Step {
                Single(Action),
                Wait(u64),
                Chord(Vec<u8>, Action),
            }
            let step = {
                let mut st = self.st.lock().unwrap();
                // 层生效期间，被改写的键直接执行层里的动作
                let layer_hit = st
                    .chord_layer
                    .as_ref()
                    .and_then(|(_, then)| then.iter().find(|t| t.key == id))
                    .map(|t| t.action.clone());
                if let Some(a) = layer_hit {
                    drop(st);
                    self.press_single(id, a);
                    return;
                }
                let mode = st.active_mode().cloned();
                // 组合键是纯 PC 本地功能，不需要同步到键盘，从 draft 读取
                let chords = st.draft.mode(&st.runtime.active_mode)
                    .or(st.draft.modes.first())
                    .map(|m| m.chords.clone())
                    .unwrap_or_default();
                if !chords.iter().any(|c| c.keys.contains(&id)) {
                    let a = mode.and_then(|m| m.keys.get(id as usize).map(|k| k.action.clone()));
                    match a {
                        Some(a) => Step::Single(a),
                        None => return,
                    }
                } else {
                    if !st.chord_pending.contains(&id) {
                        st.chord_pending.push(id);
                    }
                    let hit: Option<(Vec<u8>, Action, Vec<crate::config::ChordThen>)> = chords
                        .iter()
                        .filter(|c| c.keys.iter().all(|k| st.chord_pending.contains(k)))
                        .max_by_key(|c| c.keys.len())
                        .map(|c| (c.keys.clone(), c.action.clone(), c.then.clone()));
                    st.chord_gen += 1;
                    match hit {
                        Some((keys, action, then)) => {
                            st.chord_pending.clear();
                            if !then.is_empty() {
                                st.chord_layer = Some((keys.clone(), then));
                            }
                            st.chord_suppressed.extend(keys.iter().copied());
                            Step::Chord(keys, action)
                        }
                        None => Step::Wait(st.chord_gen),
                    }
                }
            };
            match step {
                Step::Single(a) => self.press_single(id, a),
                Step::Wait(gen) => {
                    let me = self.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(CHORD_WINDOW_MS)).await;
                        me.flush_chord_pending(gen);
                    });
                }
                Step::Chord(keys, action) => {
                    if action == Action::None || !self.can_inject() {
                        return;
                    }
                    match self.input.action_down(&action) {
                        Ok(()) => self.st.lock().unwrap().chord_held = Some((keys, action)),
                        Err(e) => self.action_error(t!("组合键：{e}", "Chord: {e}")),
                    }
                }
            }
        } else {
            enum Up {
                Chord(Option<Action>),
                Tap(Action),
                Release(Option<Action>),
            }
            let up = {
                let mut st = self.st.lock().unwrap();
                if st.chord_suppressed.remove(&id) {
                    if st.chord_layer.as_ref().is_some_and(|(ks, _)| ks.contains(&id)) {
                        st.chord_layer = None;
                    }
                    let a = if st.chord_held.as_ref().is_some_and(|(ks, _)| ks.contains(&id)) {
                        st.chord_held.take().map(|(_, a)| a)
                    } else {
                        None
                    };
                    Up::Chord(a)
                } else if let Some(p) = st.chord_pending.iter().position(|k| *k == id) {
                    // 窗口内就松开了：当作一次单键点按
                    st.chord_pending.remove(p);
                    let a = st.active_mode().and_then(|m| m.keys.get(id as usize)).map(|b| b.action.clone());
                    Up::Tap(a.unwrap_or(Action::None))
                } else {
                    Up::Release(st.held.remove(&id))
                }
            };
            match up {
                Up::Chord(Some(a)) | Up::Release(Some(a)) => self.input.action_up(&a),
                Up::Tap(a) if a != Action::None && self.can_inject() => {
                    if let Err(e) = self.input.action_tap(&a) {
                        self.action_error(format!("K{}：{e}", id + 1));
                    }
                }
                _ => {}
            }
        }
    }

    fn on_knob(self: &Arc<Self>, delta: i8) {
        if delta == 0 {
            return;
        }
        let knob = self.st.lock().unwrap().applied.config.knob.clone();
        if knob.rotate == KnobRotate::Custom {
            let a = if delta > 0 { &knob.cw } else { &knob.ccw };
            if *a != Action::None && self.can_inject() {
                for _ in 0..delta.unsigned_abs().min(10) {
                    if let Err(e) = self.input.action_tap(a) {
                        self.action_error(t!("旋钮：{e}", "Knob: {e}"));
                        break;
                    }
                }
            }
            return;
        }
        let run: Option<Action>;
        {
            let mut st = self.st.lock().unwrap();
            st.knob_touched = Instant::now();
            match st.knob_level {
                KnobLevel::Tool => {
                    let modes = &st.applied.config.modes;
                    if modes.is_empty() {
                        return;
                    }
                    let cur = modes.iter().position(|m| m.id == st.runtime.active_mode).unwrap_or(0);
                    let next = (cur as i64 + delta as i64).rem_euclid(modes.len() as i64) as usize;
                    let m = &modes[next];
                    run = Some(m.on_activate.clone());
                    st.runtime.active_mode = m.id.clone();
                }
                KnobLevel::Model => {
                    let Some(m) = st.active_mode().cloned() else { return };
                    if m.models.is_empty() {
                        return;
                    }
                    let cur = st.model_index();
                    let next = (cur as i64 + delta as i64).rem_euclid(m.models.len() as i64) as usize;
                    run = Some(m.models[next].action.clone());
                    st.runtime.model_idx.insert(m.id.clone(), next);
                }
            }
            self.store.save_runtime(&st.runtime);
        }
        if let Some(a) = run.filter(|a| *a != Action::None) {
            if self.can_inject() {
                if let Err(e) = self.input.action_tap(&a) {
                    self.action_error(t!("旋钮：{e}", "Knob: {e}"));
                }
            }
        }
        self.refresh();
        self.emit_state();
    }

    fn on_knob_press(self: &Arc<Self>) {
        let knob = self.st.lock().unwrap().applied.config.knob.clone();
        if knob.press != Action::None {
            if self.can_inject() {
                if let Err(e) = self.input.action_tap(&knob.press) {
                    self.action_error(t!("旋钮按下：{e}", "Knob press: {e}"));
                }
            }
            return;
        }
        if knob.rotate == KnobRotate::AiTool {
            let mut st = self.st.lock().unwrap();
            st.knob_level = if st.knob_level == KnobLevel::Tool { KnobLevel::Model } else { KnobLevel::Tool };
            st.knob_touched = Instant::now();
        }
        self.refresh();
        self.emit_state();
    }

    // ———————————————————— 配置 ————————————————————

    /// 把当前生效的配置写进键盘
    pub async fn write_applied(&self) -> Result<(), String> {
        let (rev, profile) = {
            let st = self.st.lock().unwrap();
            (st.applied.rev, st.applied.config.device_profile(&st.runtime.active_mode))
        };
        let seq = self.next_seq();
        let r = self.request(seq, HostMsg::Config { seq, rev, profile }, Duration::from_secs(4)).await;
        {
            let mut st = self.st.lock().unwrap();
            st.device_rev_ok = r.is_ok();
            if r.is_ok() {
                if let Some(d) = st.device.as_mut() {
                    d.config_rev = rev;
                }
            }
        }
        self.emit_state();
        r
    }

    /// 同步：草稿生效并写进键盘
    pub async fn sync(&self) -> Result<(), String> {
        if self.current_link().is_none() {
            return Err(tr("键盘未连接，连上后再同步", "Keyboard not connected; connect it to sync").into());
        }
        let previous = {
            let mut st = self.st.lock().unwrap();
            let prev = st.applied.clone();
            st.applied.config = st.draft.clone();
            st.applied.rev += 1;
            st.applied.last_sync = Some(now_string());
            prev
        };
        match self.write_applied().await {
            Ok(()) => {
                let st = self.st.lock().unwrap();
                self.store.save_applied(&st.applied);
                drop(st);
                self.refresh_force();
                self.emit_state();
                Ok(())
            }
            Err(e) => {
                self.st.lock().unwrap().applied = previous;
                self.emit_state();
                Err(t!("同步失败：{e}", "Sync failed: {e}"))
            }
        }
    }

    pub fn set_draft(&self, mut c: Config) -> usize {
        c.normalize();
        let mut st = self.st.lock().unwrap();
        self.store.save_draft(&c);
        st.draft = c;
        let n = st.unsynced();
        drop(st);
        self.emit_state();
        n
    }

    pub fn set_active_mode(self: &Arc<Self>, id: &str) {
        let run = {
            let mut st = self.st.lock().unwrap();
            let Some(m) = st.applied.config.mode(id) else { return };
            let a = m.on_activate.clone();
            st.runtime.active_mode = id.to_string();
            st.knob_level = KnobLevel::Tool;
            self.store.save_runtime(&st.runtime);
            a
        };
        if run != Action::None && self.st.lock().unwrap().control == Control::Background && self.can_inject() {
            let _ = self.input.action_tap(&run);
        }
        self.refresh();
        self.emit_state();
    }

    pub fn set_control(&self, c: Control) {
        let released: Vec<Action> = {
            let mut st = self.st.lock().unwrap();
            if st.control == c {
                return;
            }
            st.control = c;
            st.release_all()
        };
        for a in released {
            self.input.action_up(&a);
        }
        self.refresh();
        self.emit_state();
    }
}

fn host_name() -> String {
    let os = if cfg!(target_os = "macos") { "macOS" } else if cfg!(windows) { "Windows" } else { "Linux" };
    let name = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
    if name.is_empty() {
        t!("CtrlVibe 驱动 · {os}", "CtrlVibe driver · {os}")
    } else {
        t!("CtrlVibe 驱动 · {name} · {os}", "CtrlVibe driver · {name} · {os}")
    }
}

/// 每秒刷新一次：时钟、录音计时、一闪而过的灯效到期
pub async fn ticker(core: Arc<Core>) {
    let mut t = tokio::time::interval(Duration::from_millis(500));
    loop {
        t.tick().await;
        crate::voice::check_timeout(&core);
        core.refresh();
        core.send_pet_if_needed();
    }
}
