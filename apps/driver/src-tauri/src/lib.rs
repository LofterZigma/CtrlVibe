#[macro_use]
mod i18n;
mod actions;
mod ckf;
mod config;
mod engine;
mod device;
mod permissions;
mod secrets;
mod store;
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

fn register_hotkey(app: &AppHandle, core: &Arc<Core>) {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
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
            platform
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
