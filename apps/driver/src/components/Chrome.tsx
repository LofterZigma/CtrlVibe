import { useEffect, useRef, useState } from "react";
import { api, errText, type PermStatus } from "../api";
import { SELECTION_LABEL, useApp } from "../state";

export type ModalName = "device" | "account" | "help" | "voice" | null;

function BatteryIcon({ level, charging }: { level: number; charging: boolean }) {
  const color = level <= 15 && !charging ? "#ef4444" : level <= 30 ? "#f59e0b" : "#22c55e";
  return (
    <span className="battery" title={charging ? "充电中" : "电池供电"}>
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
    <header className="topbar">
      <div className="brand">
        <b>CtrlVibe</b>
        <span>键盘驱动</span>
      </div>
      <div className={`pill ${link ? "ok" : "off"}`} title={view?.device ? `${view.device.model} · ${view.device.deviceId}` : ""}>
        <i className="led" />
        {link === "usb" ? "USB 已连接" : link === "ble" ? "蓝牙已连接" : "未连接"}
        {view?.device && link && <span className="muted">· {view.device.model}</span>}
      </div>
      {!permOk("bluetooth") && <div className="pill warn">蓝牙未授权，只能用 USB</div>}
      <div className="pill" title="电量">
        {link ? (
          <>
            <BatteryIcon level={view!.battery.level} charging={view!.battery.charging} />
            {view!.battery.level}%
          </>
        ) : (
          <span className="muted">电量 --</span>
        )}
      </div>
      <div className="pill" title="拨杆档位">
        拨杆：{link ? <b>{view?.switchName || `第 ${(view?.switchPos ?? 0) + 1} 档`}</b> : <span className="muted">--</span>}
      </div>
      <div className={`pill ${view?.control === "editing" ? "accent" : ""}`} title="平时由后台进程持有键盘；编辑配置时界面临时接管">
        {view?.control === "editing" ? "界面接管中 · 按键不执行" : "后台控制 · 按键正常执行"}
      </div>
      <span className="spacer" />
      <div className="menu-wrap" ref={ref}>
        <button className="more" onClick={() => setMenu(!menu)}>
          更多 ▾
        </button>
        {menu && (
          <div className="menu">
            {item("重新连接设备", () => api.reconnect().then(() => toast("info", "正在重新连接…")))}
            {item("清空屏幕预览", clearPreview)}
            {item("设备信息", () => openModal("device"))}
            {item("账号", () => openModal("account"))}
            <hr />
            {item("退出", onQuit)}
          </div>
        )}
      </div>
    </header>
  );
}

export function ModeBar() {
  const { draft, applied, view, editMode, setEditModeId, updateDraft, select } = useApp();
  if (!draft) return null;
  return (
    <nav className="modebar">
      <span className="modebar-title">模式</span>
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
            title={synced ? "单击切换，双击编辑模式" : "新建的模式，同步后才能在键盘上使用"}
          >
            {running && <i className="running" title="键盘当前使用的模式" />}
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
              c.modes.push({ ...base, id, name: "新模式" });
              return c;
            });
            setEditModeId(id);
            select({ kind: "mode" });
          }}
        >
          + 新模式
        </button>
      )}
      <button className="mode ghost" onClick={() => select({ kind: "mode" })}>
        模式设置…
      </button>
      <span className="spacer" />
      <span className="muted small">切换后按键内容与语音键走向随之改变；键盘上转动旋钮也能切换</span>
    </nav>
  );
}

const STATUS_TEXT: Record<PermStatus, string> = {
  granted: "已授权",
  denied: "未授权",
  notDetermined: "未授权",
  notRequired: "无需授权",
  unknown: "未知",
};

export function Inspector({ openModal }: { openModal: (m: ModalName) => void }) {
  const { perms, voice, settings, saveSettings, toast, platform } = useApp();
  return (
    <aside className="inspector">
      <section>
        <h3>权限</h3>
        {platform === "windows" && <p className="hint">Windows 一般无需授权；麦克风在系统隐私设置里关掉时会显示未授权。</p>}
        <ul className="perms">
          {perms.map((p) => (
            <li key={p.id}>
              <button
                className={`perm ${p.status}`}
                disabled={!p.canOpen}
                onClick={() => api.openPermission(p.id).catch((e) => toast("error", errText(e)))}
                title={p.canOpen ? "打开对应的系统设置页" : "这个平台不需要单独设置"}
              >
                <i />
                <span className="perm-name">{p.name}</span>
                <span className="perm-status">{STATUS_TEXT[p.status]}</span>
                {p.canOpen && <span className="go">›</span>}
              </button>
              {(p.status === "denied" || p.status === "notDetermined") && <p className="perm-affects">影响：{p.affects}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>
          语音来源
          <span className="spacer" />
          <button className="mini" onClick={() => openModal("voice")}>
            设置
          </button>
        </h3>
        {settings && (
          <div className="seg small">
            <button
              className={settings.voice.source === "internal" ? "on" : ""}
              onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "internal" } })}
            >
              内部语音转化
            </button>
            <button
              className={settings.voice.source === "ime" ? "on" : ""}
              onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "ime" } })}
            >
              免费输入法
            </button>
          </div>
        )}
        {voice && (
          <div className={`status-card ${voice.ready ? "ok" : "bad"}`}>
            <p>
              <i className="led" />
              {voice.ready ? "可用" : "暂不可用"}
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
            Record 键：按一下开始、再按一下结束；或按住说话、松手结束（按住超过 {settings.voice.holdMs}ms 算按住）。
          </p>
        )}
      </section>

      <section>
        <h3>云整理</h3>
        {settings && (
          <>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={settings.polish.enabled}
                onChange={(e) => saveSettings({ ...settings, polish: { ...settings.polish, enabled: e.target.checked } })}
              />
              <span>删语气词、改口只留最后一次、并列内容成条、补标点分段</span>
            </label>
            <div className={`status-card ${voice?.keys.polish ? "ok" : "bad"}`}>
              <p>
                <i className="led" />
                {voice?.keys.polish ? `已登录 · ${settings.polish.vendor}` : "未登录"}
              </p>
              <p className="small">
                {voice?.keys.polish
                  ? `${settings.polish.model}${settings.polish.verifiedAt ? ` · 验证于 ${settings.polish.verifiedAt}` : ""}`
                  : "未登录或整理失败时，写入原始转写文字"}
              </p>
              <button className="mini" onClick={() => openModal("account")}>
                {voice?.keys.polish ? "管理账号" : "登录"}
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
      <h3>后台常驻</h3>
      <p className="hint">关闭窗口会缩到{platform === "macos" ? "菜单栏图标" : "系统托盘"}，键盘照常可用。</p>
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
        <span>开机自启（{platform === "macos" ? "LaunchAgent" : "启动项"}）</span>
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
        选中：<b>{SELECTION_LABEL(selection)}</b>
      </span>
      <span>
        模式：<b>{editMode?.name ?? "—"}</b>
      </span>
      <span className={n > 0 ? "warn" : "muted"}>{n > 0 ? `${n} 项改动未同步` : "没有未同步的改动"}</span>
      <span className="muted">
        {n > 0 ? (view?.link ? "点「同步到键盘」写入设备" : "键盘连上后才能同步") : view?.deviceRevOk === false && view?.link ? "正在把配置写入键盘…" : ""}
      </span>
      <span className="muted">上次同步：{view?.lastSync ?? "从未"}</span>
      <span className="spacer" />
      <button className="link" onClick={onGuide}>
        新手引导
      </button>
      <button className="link" onClick={() => openModal("help")}>
        帮助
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
