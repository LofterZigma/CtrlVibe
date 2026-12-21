#[macro_use]
mod i18n;
mod actions;
mod ckf;
mod config;
mod engine;
mod ble;
mod device;
mod flash;
mod permissions;
mod pet;
mod secrets;
mod store;
mod usage;
mod voice;

use crate::config::{Action, Config, Settings, VoiceSource};
use crate::engine::{Control, Core, View};
use crate::permissions::{PermId, Permission};
use crate::secrets::Slot;
use serde::Serialize;
use std::sync::Arc;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use crate::i18n::tr;

type CoreState<'a> = State<'a, Arc<Core>>;

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConfigBundle {
    draft: Config,
    applied: Config,
    defaults: Config,
}

#[tauri::command]
fn get_view(core: CoreState) -> View {
    core.view()
}

#[tauri::command]
fn get_output(core: CoreState) -> (Option<ckp::ScreenFrame>, Option<ckp::LightCmd>) {
    let st = core.st.lock().unwrap();
    (st.last_frame.clone(), st.last_light.clone())
}

#[tauri::command]
fn get_config(core: CoreState) -> ConfigBundle {
    let st = core.st.lock().unwrap();
    ConfigBundle { draft: st.draft.clone(), applied: st.applied.config.clone(), defaults: Config::default() }
}

#[tauri::command]
fn set_draft(core: CoreState, config: Config) -> usize {
    core.set_draft(config)
}

#[tauri::command]
fn revert_draft(core: CoreState) -> Config {
    let applied = core.st.lock().unwrap().applied.config.clone();
    core.set_draft(applied.clone());
    applied
}

#[tauri::command]
async fn sync_device(core: CoreState<'_>) -> Result<(), String> {
    core.inner().clone().sync().await
}

#[tauri::command]
fn set_active_mode(core: CoreState, id: String) {
    core.inner().set_active_mode(&id);
}

#[tauri::command]
fn set_editing(core: CoreState, editing: bool) {
    core.set_control(if editing { Control::Editing } else { Control::Background });
}

#[tauri::command]
fn reconnect(core: CoreState) {
    core.disconnect();
    core.wake.notify_one();
}

/// 识别到的键盘（有线 + 可选蓝牙扫描）
#[tauri::command]
async fn device_list(core: CoreState<'_>, scan_ble: bool) -> Result<Vec<device::DeviceEntry>, String> {
    Ok(device::list(core.inner(), scan_ble).await)
}

/// 切到指定设备；key 为空回到自动选择（USB 优先）
#[tauri::command]
fn connect_device(core: CoreState, key: Option<String>) {
    *core.target.lock().unwrap() = key.filter(|k| !k.is_empty());
    core.wake.notify_one();
}

#[tauri::command]
fn export_config(core: CoreState, path: String) -> Result<(), String> {
    let text = {
        let st = core.st.lock().unwrap();
        ckf::export(&st.draft, &st.settings.voice, &st.settings.polish)
    };
    std::fs::write(&path, text).map_err(|e| t!("写入文件失败：{e}", "Failed to write the file: {e}"))
}

#[tauri::command]
fn import_preview(path: String) -> Result<ckf::Imported, String> {
    let bytes = std::fs::read(&path).map_err(|e| t!("读取文件失败：{e}", "Failed to read the file: {e}"))?;
    ckf::import(&bytes).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn import_apply(app: AppHandle, core: CoreState, path: String) -> Result<usize, String> {
    let bytes = std::fs::read(&path).map_err(|e| t!("读取文件失败：{e}", "Failed to read the file: {e}"))?;
    let imported = ckf::import(&bytes).map_err(|e| format!("{e:#}"))?;
    {
        let mut st = core.st.lock().unwrap();
        if let Some(v) = imported.voice {
            st.settings.voice = v;
        }
        if let Some((enabled, vendor, base_url, model)) = imported.polish {
            let p = &mut st.settings.polish;
            if p.base_url != base_url || p.model != model {
                p.verified_at = None;
            }
            p.enabled = enabled;
            p.vendor = vendor;
            p.base_url = base_url;
            p.model = model;
        }
        st.settings.normalize();
        core.store.save_settings(&st.settings);
    }
    register_hotkey(&app, &core);
    Ok(core.set_draft(imported.config))
}

#[tauri::command]
fn get_settings(core: CoreState) -> Settings {
    core.st.lock().unwrap().settings.clone()
}

#[tauri::command]
fn set_settings(app: AppHandle, core: CoreState, mut settings: Settings) -> Settings {
    settings.normalize();
    {
        let mut st = core.st.lock().unwrap();
        // 账号状态只能由登录流程修改
        settings.polish.verified_at = if settings.polish.base_url == st.settings.polish.base_url
            && settings.polish.model == st.settings.polish.model
        {
            st.settings.polish.verified_at.clone()
        } else {
            None
        };
        st.settings = settings.clone();
        core.store.save_settings(&settings);
    }
    apply_language(&app, settings.ui.language);
    register_hotkey(&app, &core);
    // 键盘屏幕上的文字也跟着换语言
    core.refresh_force();
    core.emit_state();
    settings
}

#[tauri::command]
fn set_secret(slot: Slot, value: String) -> Result<(), String> {
    secrets::set(slot, &value).map_err(err)
}

#[tauri::command]
fn clear_secret(slot: Slot) -> Result<(), String> {
    secrets::clear(slot).map_err(err)
}

#[tauri::command]
async fn account_login(core: CoreState<'_>, vendor: String, base_url: String, model: String, key: String) -> Result<Settings, String> {
    let key = key.trim().to_string();
    let key = if key.is_empty() { secrets::get(Slot::Polish).ok_or(tr("请填写密钥", "Enter an API key"))? } else { key };
    voice::llm::verify_polish(&base_url, &key, &model).await.map_err(err)?;
    secrets::set(Slot::Polish, &key).map_err(err)?;
    let mut st = core.st.lock().unwrap();
    let p = &mut st.settings.polish;
    p.vendor = vendor;
    p.base_url = base_url;
    p.model = model;
    p.enabled = true;
    p.verified_at = Some(engine::now_string());
    core.store.save_settings(&st.settings);
    Ok(st.settings.clone())
}

#[tauri::command]
fn account_logout(core: CoreState) -> Result<Settings, String> {
    secrets::clear(Slot::Polish).map_err(err)?;
    let mut st = core.st.lock().unwrap();
    st.settings.polish.verified_at = None;
    core.store.save_settings(&st.settings);
    Ok(st.settings.clone())
}

#[tauri::command]
fn get_permissions() -> Vec<Permission> {
    permissions::check_all()
}

#[tauri::command]
fn open_permission(id: PermId) -> Result<(), String> {
    permissions::open_settings(id).map_err(err)
}

#[tauri::command]
fn voice_status(core: CoreState) -> voice::SourceStatus {
    voice::source_status(&core)
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> bool {
    app.autolaunch().is_enabled().unwrap_or(false)
}

#[tauri::command]
fn set_autostart(app: AppHandle, core: CoreState, enabled: bool) -> Result<bool, String> {
    let al = app.autolaunch();
    if enabled { al.enable() } else { al.disable() }.map_err(|e| t!("设置开机自启失败：{e}", "Failed to set start at login: {e}"))?;
    let mut st = core.st.lock().unwrap();
    st.settings.autostart = enabled;
    core.store.save_settings(&st.settings);
    refresh_tray_autostart(&app, enabled);
    Ok(enabled)
}

/// 试运行一个动作：等 delay 毫秒（让用户切到目标窗口）后执行
#[tauri::command]
async fn test_action(core: CoreState<'_>, action: Action, delay_ms: u64) -> Result<(), String> {
    tokio::time::sleep(std::time::Duration::from_millis(delay_ms.min(5000))).await;
    if !permissions::check(PermId::Accessibility).usable() {
        return Err(tr("没有辅助功能权限", "No Accessibility access").into());
    }
    core.input.action_tap(&action).map_err(err)
}

#[tauri::command]
fn finish_onboarding(core: CoreState) {
    let mut st = core.st.lock().unwrap();
    st.settings.onboarded = true;
    core.store.save_settings(&st.settings);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(windows) {
        "windows"
    } else {
        "linux"
    }
}

// ———————————————————— 宠物 ————————————————————

fn pets_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_config_dir().map(|d| d.join("pets")).map_err(err)
}

/// 解析宠物（文件夹 / pet.json / 精灵图），不保存，返回带预览图的信息
#[tauri::command]
async fn pet_inspect(path: String) -> Result<pet::PetInfo, String> {
    tauri::async_runtime::spawn_blocking(move || pet::inspect(std::path::Path::new(&path)))
        .await
        .map_err(err)?
        .map_err(|e| format!("{e:#}"))
}

/// 解析并保存到配置目录 pets/<id>/
#[tauri::command]
async fn pet_import(app: AppHandle, path: String) -> Result<pet::PetInfo, String> {
    let root = pets_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || pet::import(&root, std::path::Path::new(&path)))
        .await
        .map_err(err)?
        .map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn pet_list(app: AppHandle) -> Result<Vec<pet::PetInfo>, String> {
    Ok(pet::list(&pets_dir(&app)?))
}

/// 规整后的图集（PNG data URL）
#[tauri::command]
fn pet_sheet(app: AppHandle, id: String) -> Result<String, String> {
    pet::sheet(&pets_dir(&app)?, &id).map_err(|e| format!("{e:#}"))
}

#[tauri::command]
fn pet_delete(app: AppHandle, core: CoreState, id: String) -> Result<(), String> {
    pet::remove(&pets_dir(&app)?, &id).map_err(|e| format!("{e:#}"))?;
    // 删的正是正在用的那只：清空选择并重推
    let mut st = core.st.lock().unwrap();
    if st.draft.screen.pet_id == id {
        st.draft.screen.pet_id.clear();
    }
    if st.applied.config.screen.pet_id == id {
        st.applied.config.screen.pet_id.clear();
    }
    Ok(())
}

/// 本机 ChatGPT / Codex 桌面端的宠物文件夹
#[tauri::command]
fn pet_codex_list() -> Vec<String> {
    pet::codex_pets()
}

// ———————————————————— 语音模型下载 ————————————————————

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WhisperDlProgress {
    model: String,
    done: u64,
    total: u64,
    source: String,
}

static WHISPER_DL_BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 下载 whisper ggml 模型到 app 配置目录下的 models/ 子目录。
/// 返回保存的绝对路径。进度通过 core://whisper-dl-progress 推给界面。
/// model 可传 "ggml-tiny"（约 75 MB）或 "ggml-base"（约 142 MB）。
/// 下完会核对精确字节数和文件头，不完整的一律丢弃重来，不会留下半截文件被当成可用。
#[tauri::command]
async fn whisper_model_download(app: AppHandle, model: String) -> Result<String, String> {
    use futures::StreamExt;
    use std::io::Write;
    use std::sync::atomic::Ordering;

    let name = match model.as_str() {
        "ggml-base" => "ggml-base",
        _ => "ggml-tiny",
    };
    let expected = voice::whisper::expected_size(name).ok_or_else(|| "unknown model".to_string())?;
    let filename = format!("{name}.bin");
    let models_dir = voice::whisper::models_dir(&app);
    std::fs::create_dir_all(&models_dir).map_err(|e| e.to_string())?;
    let dest = models_dir.join(&filename);

    if voice::whisper::is_valid(&dest, expected) {
        return Ok(dest.to_string_lossy().into_owned());
    }
    if WHISPER_DL_BUSY.swap(true, Ordering::AcqRel) {
        return Err(tr("已经有一个模型在下载", "A model is already downloading").into());
    }
    struct Release;
    impl Drop for Release {
        fn drop(&mut self) {
            WHISPER_DL_BUSY.store(false, std::sync::atomic::Ordering::Release);
        }
    }
    let _release = Release;
    // 损坏、下到一半遗留的文件
    let _ = std::fs::remove_file(&dest);

    let sources = [
        format!("https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/{filename}"),
        format!("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/{filename}"),
    ];

    // 不设整体超时（慢网络下 142 MB 可能要十几分钟），只要求 30 秒内必须有数据到来
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;

    let tmp = dest.with_extension("part");
    let mut last_err = String::new();
    for source in &sources {
        let emit = |done: u64| {
            let _ = app.emit("core://whisper-dl-progress", &WhisperDlProgress {
                model: name.into(), done, total: expected, source: source.clone(),
            });
        };
        emit(0);
        let resp = match client.get(source).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => { last_err = format!("{source}: HTTP {}", r.status()); continue; }
            Err(e) => { last_err = format!("{source}: {e}"); continue; }
        };
        let mut file = match std::fs::File::create(&tmp) {
            Ok(f) => f,
            Err(e) => return Err(format!("{}: {e}", tr("无法写入模型文件", "Cannot write the model file"))),
        };
        let mut stream = resp.bytes_stream();
        let mut done: u64 = 0;
        let mut ok = false;
        let mut last_emit = std::time::Instant::now();
        loop {
            match tokio::time::timeout(std::time::Duration::from_secs(30), stream.next()).await {
                Err(_) => { last_err = format!("{source}: {}", tr("30 秒没有收到数据", "no data for 30 s")); break; }
                Ok(Some(Ok(chunk))) => {
                    if let Err(e) = file.write_all(&chunk) {
                        last_err = format!("{}: {e}", tr("写入失败（磁盘已满？）", "write failed (disk full?)"));
                        break;
                    }
                    done += chunk.len() as u64;
                    if last_emit.elapsed() >= std::time::Duration::from_millis(100) {
                        last_emit = std::time::Instant::now();
                        emit(done);
                    }
                }
                Ok(Some(Err(e))) => { last_err = format!("{source}: {e}"); break; }
                Ok(None) => { ok = true; break; }
            }
        }
        let flushed = file.flush().and_then(|_| file.sync_all());
        drop(file);
        if ok && flushed.is_ok() && done == expected {
            if let Err(e) = std::fs::rename(&tmp, &dest) {
                let _ = std::fs::remove_file(&tmp);
                return Err(e.to_string());
            }
            if voice::whisper::is_valid(&dest, expected) {
                emit(expected);
                return Ok(dest.to_string_lossy().into_owned());
            }
            let _ = std::fs::remove_file(&dest);
            last_err = format!("{source}: {}", tr("文件校验失败", "file check failed"));
        } else if ok {
            last_err = format!("{source}: {}", t!("文件不完整（{done}/{expected} 字节）", "incomplete file ({done}/{expected} bytes)"));
        }
        let _ = std::fs::remove_file(&tmp);
    }
    Err(format!("{}: {last_err}", tr("下载失败", "Download failed")))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WhisperModelState {
    name: String,
    installed: bool,
    path: String,
}

/// 各模型是否已下载完整
#[tauri::command]
fn whisper_models(app: AppHandle) -> Vec<WhisperModelState> {
    let dir = voice::whisper::models_dir(&app);
    voice::whisper::installed(&app)
        .into_iter()
        .map(|(name, installed)| WhisperModelState { path: dir.join(format!("{name}.bin")).to_string_lossy().into_owned(), name, installed })
        .collect()
}

/// 删除已下载的模型（含下到一半的残留）
#[tauri::command]
fn whisper_model_delete(app: AppHandle, model: String) -> Result<(), String> {
    if voice::whisper::expected_size(&model).is_none() {
        return Err("unknown model".into());
    }
    let p = voice::whisper::models_dir(&app).join(format!("{model}.bin"));
    for f in [p.with_extension("part"), p] {
        if f.exists() {
            std::fs::remove_file(&f).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

// ———————————————————— 开发者：刷本地固件 ————————————————————

fn esptool_dir(app: &AppHandle) -> std::path::PathBuf {
    app.path().app_config_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("esptool")
}

fn resource_dir(app: &AppHandle) -> std::path::PathBuf {
    app.path().resource_dir().unwrap_or_else(|_| std::path::PathBuf::from("."))
}

/// 刷写前检查：要写哪些段、串口、esptool 状态
#[tauri::command]
fn flash_plan(app: AppHandle, path: String) -> flash::FlashPlan {
    flash::plan(std::path::Path::new(&path), &resource_dir(&app), &esptool_dir(&app))
}

/// 下载当前平台的 esptool，进度通过 core://esptool-dl-progress 推送
#[tauri::command]
async fn esptool_download(app: AppHandle) -> Result<String, String> {
    let dir = esptool_dir(&app);
    flash::download_esptool(&app, &dir)
        .await
        .map(|p| p.display().to_string())
        .map_err(|e| format!("{e:#}"))
}

/// esptool 是否已下载（不依赖固件文件）
#[tauri::command]
fn esptool_status(app: AppHandle) -> bool {
    flash::esptool_installed(&esptool_dir(&app))
}

/// 验证已下载的 esptool 能否运行，返回版本文本
#[tauri::command]
async fn esptool_verify(app: AppHandle) -> Result<String, String> {
    let dir = esptool_dir(&app);
    tauri::async_runtime::spawn_blocking(move || flash::esptool_verify(&dir))
        .await
        .map_err(|e| e.to_string())?
}

/// 删除已下载的 esptool
#[tauri::command]
fn esptool_delete(app: AppHandle) -> Result<(), String> {
    flash::esptool_remove(&esptool_dir(&app)).map_err(|e| e.to_string())
}

/// 刷写本地固件。期间暂停探测 USB 并断开键盘，进度通过 core://flash-progress 推给界面
#[tauri::command]
async fn flash_run(app: AppHandle, core: CoreState<'_>, path: String, mode: flash::FlashMode) -> Result<(), String> {
    use std::sync::atomic::Ordering;
    let core = core.inner().clone();
    if core.flashing.swap(true, Ordering::SeqCst) {
        return Err(tr("已经在刷写了", "Already flashing").into());
    }
    core.disconnect();
    tokio::time::sleep(std::time::Duration::from_millis(800)).await;
    let plan = flash::plan(std::path::Path::new(&path), &resource_dir(&app), &esptool_dir(&app));
    let emitter = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        flash::run(&plan, mode, &mut |p| {
            let _ = emitter.emit("core://flash-progress", &p);
        })
    })
    .await
    .map_err(err)
    .and_then(|r| r.map_err(|e| format!("{e:#}")));
    core.flashing.store(false, Ordering::SeqCst);
    core.wake.notify_one();
    res
}

/// 「单独按一下修饰键」快捷键的目标键；None 表示不启用
static MOD_TARGET: std::sync::Mutex<Option<Vec<rdev::Key>>> = std::sync::Mutex::new(None);

fn modifier_keys(s: &str) -> Option<Vec<rdev::Key>> {
    use rdev::Key::*;
    match s.trim().to_ascii_lowercase().as_str() {
        "meta" | "command" | "cmd" | "super" | "win" => Some(vec![MetaLeft, MetaRight]),
        "control" | "ctrl" => Some(vec![ControlLeft, ControlRight]),
        "alt" | "option" => Some(vec![Alt, AltGr]),
        "shift" => Some(vec![ShiftLeft, ShiftRight]),
        _ => None,
    }
}

/// 常驻监听线程：按下目标修饰键、期间没按过别的键或鼠标，松开时触发整理
fn start_modifier_listener(core: Arc<Core>) {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(move || {
        std::thread::spawn(move || {
            let mut down = false;
            let mut dirty = false;
            let res = rdev::listen(move |ev| {
                let hit = |k: &rdev::Key| MOD_TARGET.lock().unwrap().as_ref().map_or(false, |v| v.contains(k));
                match ev.event_type {
                    rdev::EventType::KeyPress(k) => {
                        if hit(&k) {
                            if !down {
                                down = true;
                                dirty = false;
                            }
                        } else if down {
                            dirty = true;
                        }
                    }
                    rdev::EventType::KeyRelease(k) => {
                        if hit(&k) {
                            if down && !dirty {
                                tauri::async_runtime::spawn(voice::ime_polish(core.clone()));
                            }
                            down = false;
                        }
                    }
                    rdev::EventType::ButtonPress(_) => {
                        if down {
                            dirty = true;
                        }
                    }
                    _ => {}
                }
            });
            if let Err(e) = res {
                log::warn!("modifier hotkey listener stopped: {e:?}");
            }
        });
    });
}

fn register_hotkey(app: &AppHandle, core: &Arc<Core>) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    *MOD_TARGET.lock().unwrap() = None;
    let (source, hotkey) = {
        let st = core.st.lock().unwrap();
        (st.settings.voice.source, st.settings.voice.ime.hotkey.clone())
    };
    if source != VoiceSource::Ime || hotkey.trim().is_empty() {
        return;
    }
    if !permissions::check(PermId::InputMonitoring).usable() {
        core.toast("warn", tr("没有输入监控权限，输入法整理快捷键不可用", "No Input Monitoring access; the IME polish shortcut is unavailable"));
        return;
    }
    if let Some(keys) = modifier_keys(&hotkey) {
        *MOD_TARGET.lock().unwrap() = Some(keys);
        start_modifier_listener(core.clone());
        return;
    }
    let c = core.clone();
    if let Err(e) = gs.on_shortcut(hotkey.as_str(), move |_app, _sc, ev| {
        if ev.state == ShortcutState::Pressed {
            tauri::async_runtime::spawn(voice::ime_polish(c.clone()));
        }
    }) {
        core.toast("error", t!("快捷键 {hotkey} 注册失败：{e}", "Failed to register shortcut {hotkey}: {e}"));
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// 退出前检查未同步的改动；有就把窗口叫出来让用户确认
fn request_quit(app: &AppHandle) {
    let core = app.state::<Arc<Core>>();
    if core.st.lock().unwrap().unsynced() > 0 {
        show_main(app);
        let _ = app.emit("core://quit-requested", ());
    } else {
        app.exit(0);
    }
}

const TRAY_AUTOSTART: &str = "autostart";

fn refresh_tray_autostart(app: &AppHandle, enabled: bool) {
    if let Some(item) = app.try_state::<CheckMenuItem<tauri::Wry>>() {
        let _ = item.set_checked(enabled);
    }
}

/// 托盘菜单里的文字项，换语言时改文字
struct TrayItems {
    show: MenuItem<tauri::Wry>,
    reconnect: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

/// 后端文案（提示、键盘屏幕、托盘）切到设置里的语言
fn apply_language(app: &AppHandle, lang: config::Language) {
    i18n::set_english(lang == config::Language::En);
    if let Some(t) = app.try_state::<TrayItems>() {
        let _ = t.show.set_text(tr("打开 CtrlVibe", "Open CtrlVibe"));
        let _ = t.reconnect.set_text(tr("重新连接键盘", "Reconnect keyboard"));
        let _ = t.quit.set_text(tr("退出", "Quit"));
    }
    if let Some(item) = app.try_state::<CheckMenuItem<tauri::Wry>>() {
        let _ = item.set_text(tr("开机自启", "Start at login"));
    }
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(tr("CtrlVibe 键盘驱动", "CtrlVibe keyboard driver")));
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", tr("打开 CtrlVibe", "Open CtrlVibe"), true, None::<&str>)?;
    let reconnect = MenuItem::with_id(app, "reconnect", tr("重新连接键盘", "Reconnect keyboard"), true, None::<&str>)?;
    let autostart = CheckMenuItem::with_id(
        app,
        TRAY_AUTOSTART,
        tr("开机自启", "Start at login"),
        true,
        app.autolaunch().is_enabled().unwrap_or(false),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", tr("退出", "Quit"), true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&show, &reconnect, &sep, &autostart, &sep, &quit])?;
    app.manage(TrayItems { show: show.clone(), reconnect: reconnect.clone(), quit: quit.clone() });
    app.manage(autostart);
    TrayIconBuilder::with_id("main")
        .icon(app.default_window_icon().cloned().expect("缺少应用图标"))
        .tooltip(tr("CtrlVibe 键盘驱动", "CtrlVibe keyboard driver"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, ev| match ev.id().as_ref() {
            "show" => show_main(app),
            "reconnect" => {
                let core = app.state::<Arc<Core>>();
                core.disconnect();
                core.wake.notify_one();
            }
            TRAY_AUTOSTART => {
                let al = app.autolaunch();
                let now = !al.is_enabled().unwrap_or(false);
                let _ = if now { al.enable() } else { al.disable() };
                let core = app.state::<Arc<Core>>();
                let mut st = core.st.lock().unwrap();
                st.settings.autostart = now;
                core.store.save_settings(&st.settings);
                drop(st);
                refresh_tray_autostart(app, now);
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--autostart"])))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            get_view,
            get_output,
            get_config,
            set_draft,
            revert_draft,
            sync_device,
            set_active_mode,
            set_editing,
            reconnect,
            device_list,
            connect_device,
            export_config,
            import_preview,
            import_apply,
            get_settings,
            set_settings,
            set_secret,
            clear_secret,
            account_login,
            account_logout,
            get_permissions,
            open_permission,
            voice_status,
            get_autostart,
            set_autostart,
            test_action,
            finish_onboarding,
            quit_app,
            platform,
            pet_inspect,
            pet_import,
            pet_list,
            pet_sheet,
            pet_delete,
            pet_codex_list,
            flash_plan,
            esptool_download,
            esptool_status,
            esptool_verify,
            esptool_delete,
            flash_run,
            whisper_model_download,
            whisper_models,
            whisper_model_delete
        ])
        .setup(|app| {
            let dir = app.path().app_config_dir().expect("找不到配置目录");
            let core = Core::new(app.handle().clone(), store::Store::new(dir));
            app.manage(core.clone());
            let lang = core.st.lock().unwrap().settings.ui.language;
            i18n::set_english(lang == config::Language::En);
            build_tray(app.handle())?;
            register_hotkey(app.handle(), &core);
            tauri::async_runtime::spawn(device::run(core.clone()));
            tauri::async_runtime::spawn(engine::ticker(core.clone()));
            tauri::async_runtime::spawn(usage::run());
            let autostarted = std::env::args().any(|a| a == "--autostart");
            if !autostarted {
                show_main(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, ev| {
            if let WindowEvent::CloseRequested { api, .. } = ev {
                // 关窗口只是缩到托盘，键盘照常可用
                api.prevent_close();
                let _ = window.hide();
                if let Some(core) = window.app_handle().try_state::<Arc<Core>>() {
                    core.set_control(Control::Background);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("CtrlVibe 启动失败");
}
