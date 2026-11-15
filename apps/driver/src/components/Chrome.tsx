import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { api, errText, type PermStatus } from "../api";
import { tr } from "../i18n";
import { SELECTION_LABEL, useApp } from "../state";
import logo from "../logo.svg";

export type ModalName = "device" | "account" | "help" | "voice" | null;

function BatteryIcon({ level, charging }: { level: number; charging: boolean }) {
  const color = level <= 15 && !charging ? "#ef4444" : level <= 30 ? "#f59e0b" : "#22c55e";
  return (
    <span className="battery" title={charging ? tr("充电中", "Charging") : tr("电池供电", "On battery")}>
      <span className="battery-fill" style={{ width: `${level}%`, background: color }} />
      {charging && <span className="battery-bolt">⚡</span>}
    </span>
  );
}

export function TopBar({ openModal, onQuit }: { openModal: (m: ModalName) => void; onQuit: () => void }) {
  const { view, permOk, clearPreview, toast } = useApp();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMenu(false);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const link = view?.link;
  const item = (label: string, fn: () => void) => (
    <button
      onClick={() => {
        setMenu(false);
        fn();
      }}
    >
      {label}
    </button>
  );

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src={logo} alt="" className="logo" draggable={false} />
        <b data-tauri-drag-region>CtrlVibe</b>
      </div>
      <div data-tauri-drag-region className={`pill ${link ? "ok" : "off"}`} title={view?.device ? `${view.device.model} · ${view.device.deviceId}` : ""}>
        <i className="led" />
        {link === "usb" ? tr("USB 已连接", "USB connected") : link === "ble" ? tr("蓝牙已连接", "Bluetooth connected") : tr("未连接", "Not connected")}
        {view?.device && link && <span className="muted">· {view.device.model}</span>}
      </div>
      {!permOk("bluetooth") && <div className="pill warn">{tr("蓝牙未授权，只能用 USB", "Bluetooth not allowed, USB only")}</div>}
      <div data-tauri-drag-region className="pill" title={tr("电量", "Battery")}>
        {link ? (
          <>
            <BatteryIcon level={view!.battery.level} charging={view!.battery.charging} />
            {view!.battery.level}%
          </>
        ) : (
          <span className="muted">{tr("电量 --", "Battery --")}</span>
        )}
      </div>
      <div data-tauri-drag-region className="pill" title={tr("拨杆档位", "Switch position")}>
        {tr("拨杆：", "Switch: ")}{link ? <b>{view?.switchName || tr(`第 ${(view?.switchPos ?? 0) + 1} 档`, `Position ${(view?.switchPos ?? 0) + 1}`)}</b> : <span className="muted">--</span>}
      </div>
      <div data-tauri-drag-region className={`pill ${view?.control === "editing" ? "accent" : ""}`} title={tr("平时由后台进程持有键盘；编辑配置时界面临时接管", "The background process holds the keyboard; the window takes over while editing")}>
        {view?.control === "editing" ? tr("界面接管中 · 按键不执行", "Window in control · keys paused") : tr("后台控制 · 按键正常执行", "Background control · keys active")}
      </div>
      <span className="spacer" data-tauri-drag-region />
      <div className="menu-wrap" ref={ref}>
        <button className="more" onClick={() => setMenu(!menu)}>
          {tr("更多 ▾", "More ▾")}
        </button>
        {menu && (
          <div className="menu">
            {item(tr("重新连接设备", "Reconnect device"), () => api.reconnect().then(() => toast("info", tr("正在重新连接…", "Reconnecting…"))))}
            {item(tr("清空屏幕预览", "Clear screen preview"), clearPreview)}
            {item(tr("设备信息", "Device info"), () => openModal("device"))}
            {item(tr("账号", "Account"), () => openModal("account"))}
            <hr />
            {item(tr("退出", "Quit"), onQuit)}
          </div>
        )}
      </div>
      <WindowControls />
    </header>
  );
}

/** 自绘的最小化、最大化、关闭按钮（窗口没有系统标题栏） */
function WindowControls() {
  const win = getCurrentWindow();
  const [max, setMax] = useState(false);
  useEffect(() => {
    win.isMaximized().then(setMax);
    const off = win.onResized(() => win.isMaximized().then(setMax));
    return () => {
      off.then((f) => f());
    };
  }, [win]);
  return (
    <div className="winctl">
      <button title={tr("最小化", "Minimize")} onClick={() => win.minimize()}>
        <svg viewBox="0 0 10 10"><path d="M0 5h10" /></svg>
      </button>
      <button title={max ? tr("还原", "Restore") : tr("最大化", "Maximize")} onClick={() => win.toggleMaximize()}>
        {max ? (
          <svg viewBox="0 0 10 10"><path d="M2 0h8v8M0 2h8v8H0z" /></svg>
        ) : (
          <svg viewBox="0 0 10 10"><path d="M0 0h10v10H0z" /></svg>
        )}
      </button>
      <button className="close" title={tr("关闭（缩到托盘）", "Close (keep in tray)")} onClick={() => win.close()}>
        <svg viewBox="0 0 10 10"><path d="M0 0l10 10M10 0L0 10" /></svg>
      </button>
    </div>
  );
}

export function ModeBar() {
  const { draft, applied, view, editMode, setEditModeId, updateDraft, select } = useApp();
  if (!draft) return null;
  return (
    <nav className="modebar">
      <span className="modebar-title">{tr("模式", "Modes")}</span>
      {draft.modes.map((m) => {
        const synced = applied?.modes.some((a) => a.id === m.id);
        const running = view?.activeMode === m.id;
        return (
          <button
            key={m.id}
            className={`mode ${editMode?.id === m.id ? "sel" : ""}`}
            onClick={() => {
              setEditModeId(m.id);
              if (synced) api.setActiveMode(m.id);
            }}
            onDoubleClick={() => select({ kind: "mode" })}
            title={synced ? tr("单击切换，双击编辑模式", "Click to switch, double-click to edit") : tr("新建的模式，同步后才能在键盘上使用", "New mode; sync before using it on the keyboard")}
          >
            {running && <i className="running" title={tr("键盘当前使用的模式", "Mode in use on the keyboard")} />}
            {m.name}
            {!synced && <span className="dot" />}
          </button>
        );
      })}
      {view?.control === "editing" && (
        <button
          className="mode add"
          onClick={() => {
            const id = `mode-${Date.now().toString(36)}`;
            updateDraft((c) => {
              const base = structuredClone(c.modes[0]);
              c.modes.push({ ...base, id, name: tr("新模式", "New mode") });
              return c;
            });
            setEditModeId(id);
            select({ kind: "mode" });
          }}
        >
          {tr("+ 新模式", "+ New mode")}
        </button>
      )}
      <span className="spacer" />
      <span className="muted small">{tr("切换后按键内容与语音键走向随之改变；键盘上转动旋钮也能切换", "Switching changes key actions and voice output; you can also turn the knob")}</span>
    </nav>
  );
}

const STATUS_TEXT: Record<PermStatus, string> = {
  granted: tr("已授权", "Allowed"),
  denied: tr("未授权", "Not allowed"),
  notDetermined: tr("未授权", "Not allowed"),
  notRequired: tr("无需授权", "Not needed"),
  unknown: tr("未知", "Unknown"),
};

export function Inspector({ openModal }: { openModal: (m: ModalName) => void }) {
  const { perms, voice, settings, saveSettings, toast, platform } = useApp();
  return (
    <aside className="inspector">
      <section>
        <h3>{tr("权限", "Permissions")}</h3>
        {platform === "windows" && <p className="hint">{tr("Windows 一般无需授权；麦克风在系统隐私设置里关掉时会显示未授权。", "Windows usually needs no permissions; the microphone shows as not allowed if it is turned off in privacy settings.")}</p>}
        <ul className="perms">
          {perms.map((p) => (
            <li key={p.id}>
              <button
                className={`perm ${p.status}`}
                disabled={!p.canOpen}
                onClick={() => api.openPermission(p.id).catch((e) => toast("error", errText(e)))}
                title={p.canOpen ? tr("打开对应的系统设置页", "Open the matching system settings page") : tr("这个平台不需要单独设置", "Not needed on this platform")}
              >
                <i />
                <span className="perm-name">{p.name}</span>
                <span className="perm-status">{STATUS_TEXT[p.status]}</span>
                {p.canOpen && <span className="go">›</span>}
              </button>
              {(p.status === "denied" || p.status === "notDetermined") && <p className="perm-affects">{tr("影响：", "Affects: ")}{p.affects}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>
          {tr("语音来源", "Voice source")}
          <span className="spacer" />
          <button className="mini" onClick={() => openModal("voice")}>
            {tr("设置", "Settings")}
          </button>
        </h3>
        {settings && (
          <div className="seg small">
            <button
              className={settings.voice.source === "internal" ? "on" : ""}
              onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "internal" } })}
            >
              {tr("内部语音转化", "Built-in speech")}
            </button>
            <button
              className={settings.voice.source === "ime" ? "on" : ""}
              onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "ime" } })}
            >
              {tr("免费输入法", "Free input method")}
            </button>
          </div>
        )}
        {voice && (
          <div className={`status-card ${voice.ready ? "ok" : "bad"}`}>
            <p>
              <i className="led" />
              {voice.ready ? tr("可用", "Ready") : tr("暂不可用", "Not ready")}
            </p>
            <p className="small">{voice.summary}</p>
            {voice.problems.map((p) => (
              <p key={p} className="small bad">
                · {p}
              </p>
            ))}
          </div>
        )}
        {settings && (
          <p className="hint">
            {tr("Record 键：按一下开始、再按一下结束；或按住说话、松手结束（按住超过", "Record key: press to start and again to stop, or hold to talk and release (holding longer than ")} {settings.voice.holdMs}{tr("ms 算按住）。", " ms counts as hold).")}
          </p>
        )}
      </section>

      <section>
        <h3>{tr("云整理", "Cloud polish")}</h3>
        {settings && (
          <>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={settings.polish.enabled}
                onChange={(e) => saveSettings({ ...settings, polish: { ...settings.polish, enabled: e.target.checked } })}
              />
              <span>{tr("删语气词、改口只留最后一次、并列内容成条、补标点分段", "Remove fillers, keep only the last correction, turn lists into items, add punctuation and paragraphs")}</span>
            </label>
            <div className={`status-card ${voice?.keys.polish ? "ok" : "bad"}`}>
              <p>
                <i className="led" />
                {voice?.keys.polish ? tr(`已登录 · ${settings.polish.vendor}`, `Signed in · ${settings.polish.vendor}`) : tr("未登录", "Not signed in")}
              </p>
              <p className="small">
                {voice?.keys.polish
                  ? `${settings.polish.model}${settings.polish.verifiedAt ? tr(` · 验证于 ${settings.polish.verifiedAt}`, ` · verified ${settings.polish.verifiedAt}`) : ""}`
                  : tr("未登录或整理失败时，写入原始转写文字", "When not signed in or polishing fails, the raw transcript is typed")}
              </p>
              <button className="mini" onClick={() => openModal("account")}>
                {voice?.keys.polish ? tr("管理账号", "Manage account") : tr("登录", "Sign in")}
              </button>
            </div>
          </>
        )}
      </section>

      <Resident />
    </aside>
  );
}

function Resident() {
  const { platform, toast } = useApp();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    api.getAutostart().then(setOn).catch(() => setOn(false));
  }, []);
  return (
    <section>
      <h3>{tr("后台常驻", "Run in background")}</h3>
      <p className="hint">{tr("关闭窗口会缩到", "Closing the window keeps it in the ")}{platform === "macos" ? tr("菜单栏图标", "menu bar") : tr("系统托盘", "system tray")}{tr("，键盘照常可用。", "; the keyboard keeps working.")}</p>
      <label className="switch-row">
        <input
          type="checkbox"
          checked={!!on}
          disabled={on === null}
          onChange={async (e) => {
            try {
              setOn(await api.setAutostart(e.target.checked));
            } catch (err) {
              toast("error", errText(err));
            }
          }}
        />
        <span>{tr("开机自启（", "Start at login (")}{platform === "macos" ? "LaunchAgent" : tr("启动项", "startup item")}）</span>
      </label>
    </section>
  );
}

export function StatusBar({ openModal, onGuide }: { openModal: (m: ModalName) => void; onGuide: () => void }) {
  const { view, selection, editMode } = useApp();
  const n = view?.unsynced ?? 0;
  return (
    <footer className="statusbar">
      <span>
        {tr("选中：", "Selected: ")}<b>{SELECTION_LABEL(selection)}</b>
      </span>
      <span>
        {tr("模式：", "Mode: ")}<b>{editMode?.name ?? "—"}</b>
      </span>
      <span className={n > 0 ? "warn" : "muted"}>{n > 0 ? tr(`${n} 项改动未同步`, `${n} unsynced changes`) : tr("没有未同步的改动", "No unsynced changes")}</span>
      <span className="muted">
        {n > 0 ? (view?.link ? tr("点「同步到键盘」写入设备", "Click \"Sync to keyboard\" to write them") : tr("键盘连上后才能同步", "Connect the keyboard to sync")) : view?.deviceRevOk === false && view?.link ? tr("正在把配置写入键盘…", "Writing config to keyboard…") : ""}
      </span>
      <span className="muted">{tr("上次同步：", "Last sync: ")}{view?.lastSync ?? tr("从未", "never")}</span>
      <span className="spacer" />
      <button className="link" onClick={onGuide}>
        {tr("新手引导", "Getting started")}
      </button>
      <button className="link" onClick={() => openModal("help")}>
        {tr("帮助", "Help")}
      </button>
    </footer>
  );
}

export function Toasts() {
  const { toasts } = useApp();
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
