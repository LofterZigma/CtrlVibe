import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";
import { api, errText, type DeviceEntry, type PermStatus } from "../api";
import { tr } from "../i18n";
import { SELECTION_LABEL, useApp } from "../state";
import logo from "../logo.svg";

export type ModalName = "device" | "account" | "help" | null;

function BatteryIcon({ level, charging }: { level: number; charging: boolean }) {
  const color = level <= 15 && !charging ? "#ef4444" : level <= 30 ? "#f59e0b" : "#22c55e";
  return (
    <span className="battery" title={charging ? tr("充电中", "Charging") : tr("电池供电", "On battery")}>
      <span className="battery-fill" style={{ width: `${level}%`, background: color }} />
      {charging && <span className="battery-bolt">⚡</span>}
    </span>
  );
}

/** 连接卡片：鼠标移上去向下展开识别到的设备（有线 + 蓝牙），点一下切换 */
function LinkPill() {
  const { view, toast } = useApp();
  const link = view?.link;
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<DeviceEntry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const gen = useRef(0);
  const scanned = useRef(false);

  // 有线列表毫秒级；蓝牙扫描要几秒，扫完再整体替换
  const load = () => {
    const g = ++gen.current;
    scanned.current = false;
    api.deviceList(false).then((l) => g === gen.current && !scanned.current && setList(l)).catch(() => {});
    setScanning(true);
    api
      .deviceList(true)
      .then((l) => {
        if (g !== gen.current) return;
        scanned.current = true;
        setList(l);
      })
      .catch(() => {})
      .finally(() => g === gen.current && setScanning(false));
  };

  // 连接变了（切换成功、拔线）：刷新有线部分和“已连接”标记，保留已扫到的蓝牙设备
  useEffect(() => {
    setPending(null);
    if (!open) return;
    api
      .deviceList(false)
      .then((fresh) =>
        setList((prev) => [...fresh, ...prev.filter((d) => d.link === "ble" && !fresh.some((f) => f.key === d.key)).map((d) => ({ ...d, connected: false }))]),
      )
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, view?.device?.deviceId]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const enter = () => {
    window.clearTimeout(timer.current);
    if (!open) {
      setOpen(true);
      load();
    }
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setOpen(false);
      gen.current++;
      setScanning(false);
    }, 200);
  };
  const choose = (d: DeviceEntry | null) => {
    setPending(d ? d.key : "auto");
    api
      .connectDevice(d ? d.key : null)
      .then(() => toast("info", d ? tr(`正在切换到 ${d.name}（${d.detail}）…`, `Switching to ${d.name} (${d.detail})…`) : tr("已改为自动选择（USB 优先）", "Switched to automatic (USB first)")))
      .catch((e) => {
        setPending(null);
        toast("error", errText(e));
      });
  };

  return (
    <div className="link-wrap" onMouseEnter={enter} onMouseLeave={leave}>
      <div className={`pill ${link ? "ok" : "off"}`} title={view?.device ? `${view.device.model} · ${view.device.deviceId}` : ""}>
        <i className="led" />
        {link === "usb" ? tr("USB 已连接", "USB connected") : link === "ble" ? tr("蓝牙已连接", "Bluetooth connected") : tr("未连接", "Not connected")}
        {view?.device && link && <span className="muted">· {view.device.model}</span>}
        <span className="caret">▾</span>
      </div>
      {open && (
        <div className="devlist">
          <div className="devlist-head">
            <span>{tr("识别到的设备", "Detected devices")}</span>
            {scanning && <span className="muted">{tr("正在扫描蓝牙…", "Scanning Bluetooth…")}</span>}
          </div>
          {list.length === 0 && (
            <p className="devlist-empty">{scanning ? tr("正在查找…", "Looking…") : tr("没有识别到键盘。插上 USB 线或打开键盘蓝牙。", "No keyboard found. Plug in USB or turn on its Bluetooth.")}</p>
          )}
          {list.map((d) => (
            <button key={d.key} className={`dev ${d.connected ? "on" : ""}`} disabled={d.connected || pending === d.key} onClick={() => choose(d)}>
              <span className={`dev-kind ${d.link}`}>{d.link === "usb" ? "USB" : tr("蓝牙", "BLE")}</span>
              <span className="dev-main">
                <b>{d.name}</b>
                <small>{d.detail}</small>
              </span>
              <span className="dev-state">{d.connected ? tr("已连接", "Connected") : pending === d.key ? tr("切换中…", "Switching…") : tr("切换", "Switch")}</span>
            </button>
          ))}
          <hr />
          <button className="dev auto" disabled={pending === "auto"} onClick={() => choose(null)}>
            {tr("自动选择（USB 优先）", "Automatic (USB first)")}
          </button>
        </div>
      )}
    </div>
  );
}

export function TopBar({ openModal, onQuit }: { openModal: (m: ModalName) => void; onQuit: () => void }) {
  const { view, permOk, clearPreview, toast, platform } = useApp();
  const mac = platform === "macos";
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
    <header className={`topbar${mac ? " mac" : ""}`} data-tauri-drag-region>
      <div className="brand" data-tauri-drag-region>
        <img src={logo} alt="" className="logo" draggable={false} />
        <b data-tauri-drag-region>CtrlVibe</b>
      </div>
      <div className="status-strip" data-tauri-drag-region>
      <LinkPill />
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
      {!mac && <WindowControls />}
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
      <span className="modebar-hint">{tr("切换模式会改变按键内容与语音走向 · 转动旋钮也能切换", "Switching changes key actions and voice output · the knob switches too")}</span>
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

export function Inspector() {
  const { perms, toast, platform } = useApp();
  return (
    <div className="inspector">
      <section>
        <h3>{tr("权限", "Permissions")}</h3>
        {platform === "windows" && <p className="hint">{tr("Windows 一般无需授权。录音用键盘自带的麦克风，不占用电脑的麦克风权限。", "Windows usually needs no permissions. Recording uses the keyboard's own microphone, so no computer microphone access is needed.")}</p>}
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

      <Resident />
    </div>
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
