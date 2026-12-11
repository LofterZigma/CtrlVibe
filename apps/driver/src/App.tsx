import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errText, type Imported } from "./api";
import { Inspector, ModeBar, StatusBar, Toasts, TopBar, type ModalName } from "./components/Chrome";
import { AccountModal, DeviceInfoModal, HelpModal, ImportModal, QuitModal } from "./components/Modals";
import { Onboarding } from "./components/Onboarding";
import { useKeyboard3D } from "./components/Keyboard3D";
import { KeysPage, KnobEditor, LightsEditor, ModeEditor, ScreenEditor, SwitchEditor } from "./editors/Editors";
import { SettingsPage } from "./editors/Settings";
import { VoicePage } from "./editors/Voice";
import { tr } from "./i18n";
import { AppProvider, useApp, type Selection } from "./state";

export function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}

function Shell() {
  const { settings, view, selection, toast, quitAsked, setQuitAsked, replaceDraft } = useApp();
  const [modal, setModal] = useState<ModalName>(null);
  const [guide, setGuide] = useState(false);
  const [imported, setImported] = useState<{ path: string; preview: Imported } | null>(null);
  const [syncing, setSyncing] = useState(false);

  useEffect(() => {
    if (settings && !settings.onboarded) setGuide(true);
  }, [settings?.onboarded]); // eslint-disable-line react-hooks/exhaustive-deps

  const editing = view?.control === "editing";
  const unsynced = view?.unsynced ?? 0;

  const quit = () => (unsynced > 0 ? setQuitAsked(true) : api.quit());

  const doSync = async () => {
    setSyncing(true);
    try {
      await api.sync();
      toast("ok", tr("已同步到键盘", "Synced to keyboard"));
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setSyncing(false);
    }
  };

  const doExport = async () => {
    const path = await save({ defaultPath: "CtrlVibe.ckf", filters: [{ name: tr("CtrlVibe 配置", "CtrlVibe config"), extensions: ["ckf"] }] });
    if (!path) return;
    try {
      await api.exportConfig(path);
      toast("ok", tr("已导出（不含密钥）", "Exported (keys not included)"));
    } catch (e) {
      toast("error", errText(e));
    }
  };

  const doImport = async () => {
    const path = await open({ multiple: false, filters: [{ name: tr("CtrlVibe 配置", "CtrlVibe config"), extensions: ["ckf", "json", "ini", "txt"] }] });
    if (typeof path !== "string") return;
    try {
      setImported({ path, preview: await api.importPreview(path) });
    } catch (e) {
      toast("error", errText(e));
    }
  };

  return (
    <div className="shell">
      <TopBar openModal={setModal} onQuit={quit} />
      <ModeBar />
      <div className="workspace">
        <Stage
          toolbar={
            <div className="floatbar">
              <button className={`fb-edit ${editing ? "on" : ""}`} onClick={() => api.setEditing(!editing)}>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  {editing ? <path d="M3 8.5l3.2 3.2L13 4.8" /> : <path d="M11.2 2.3l2.5 2.5-8 8-3.4.9.9-3.4z" />}
                </svg>
                {editing ? tr("退出编辑", "Done") : tr("编辑配置", "Edit")}
              </button>
              <span className="fb-sep" />
              <button className="fb-ghost" onClick={doImport} disabled={!editing} title={editing ? "" : tr("先点「编辑配置」", "Click \"Edit config\" first")}>
                {tr("导入", "Import")}
              </button>
              <button className="fb-ghost" onClick={doExport}>
                {tr("导出", "Export")}
              </button>
              <button
                className="fb-ghost"
                disabled={unsynced === 0}
                onClick={async () => {
                  try {
                    replaceDraft(await api.revertDraft());
                    toast("info", tr("已放弃未同步的改动", "Discarded unsynced changes"));
                  } catch (e) {
                    toast("error", errText(e));
                  }
                }}
              >
                {tr("放弃改动", "Discard")}
              </button>
              <span className="fb-sep" />
              <button className="fb-sync" disabled={unsynced === 0 || !view?.link || syncing} onClick={doSync} title={view?.link ? "" : tr("键盘未连接", "Keyboard not connected")}>
                {syncing ? tr("同步中…", "Syncing…") : tr(`同步到键盘${unsynced ? ` · ${unsynced}` : ""}`, `Sync${unsynced ? ` · ${unsynced}` : ""}`)}
              </button>
            </div>
          }
        />
        <aside className="side-panel">
          <div className="side-inner" key={selection.kind}>
            {selection.kind === "key" && <KeysPage />}
            {selection.kind === "knob" && <KnobEditor />}
            {selection.kind === "switch" && <SwitchEditor />}
            {selection.kind === "lights" && <LightsEditor />}
            {selection.kind === "screen" && <ScreenEditor />}
            {selection.kind === "mode" && <ModeEditor />}
            {selection.kind === "voice" && <VoicePage openModal={setModal} />}
            {selection.kind === "settings" && (
              <SettingsPage>
                <Inspector />
              </SettingsPage>
            )}
          </div>
        </aside>
      </div>
      <StatusBar openModal={setModal} onGuide={() => setGuide(true)} />

      {modal === "device" && <DeviceInfoModal onClose={() => setModal(null)} />}
      {modal === "account" && <AccountModal onClose={() => setModal(null)} />}
      {modal === "help" && <HelpModal onClose={() => setModal(null)} />}
      {imported && <ImportModal path={imported.path} preview={imported.preview} onClose={() => setImported(null)} />}
      {quitAsked && <QuitModal onClose={() => setQuitAsked(false)} />}
      {guide && <Onboarding onDone={() => setGuide(false)} />}
      <Toasts />
    </div>
  );
}

const Svg = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

const NAV: { kind: Selection["kind"]; part: string; label: string; icon: ReactNode }[] = [
  { kind: "screen", part: "screen", label: tr("屏幕", "Screen"), icon: <Svg><rect x="3" y="5" width="18" height="12" rx="2" /><path d="M7 9h6M7 13h4" /></Svg> },
  { kind: "key", part: "key", label: tr("按键", "Keys"), icon: <Svg><rect x="3" y="3" width="7" height="7" rx="2" /><rect x="14" y="3" width="7" height="7" rx="2" /><rect x="3" y="14" width="7" height="7" rx="2" /><rect x="14" y="14" width="7" height="7" rx="2" /></Svg> },
  { kind: "voice", part: "voice", label: tr("录音", "Record"), icon: <Svg><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" /></Svg> },
  { kind: "knob", part: "knob", label: tr("旋钮", "Knob"), icon: <Svg><circle cx="12" cy="12" r="8" /><path d="M12 4v5" /><path d="M5.5 18.5l-1.5 1.5M18.5 18.5l1.5 1.5" /></Svg> },
  { kind: "switch", part: "switch", label: tr("拨杆", "Switch"), icon: <Svg><rect x="3" y="9" width="18" height="6" rx="3" /><rect x="10" y="6" width="4" height="12" rx="1.5" /></Svg> },
  { kind: "lights", part: "lights", label: tr("灯条", "Lights"), icon: <Svg><rect x="3" y="15" width="18" height="3" rx="1.5" /><path d="M6 11l-1-2M12 10V7M18 11l1-2" /></Svg> },
  { kind: "mode", part: "mode", label: tr("模式", "Modes"), icon: <Svg><path d="M12 3l9 5-9 5-9-5z" /><path d="M3 13l9 5 9-5" /></Svg> },
];

/** 中间：3D 键盘 + 左侧按钮 + 框选连线 */
function Stage({ toolbar }: { toolbar: ReactNode }) {
  const { selection, select, frame, light, previewCleared, pressed, view, editMode } = useApp();
  const host = useRef<HTMLDivElement>(null);
  const overlay = useRef<SVGSVGElement>(null);
  const dark = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
  useKeyboard3D(
    host,
    overlay,
    {
      selection,
      chordKeys: selection.kind === "key" && selection.chord !== undefined ? editMode?.chords?.[selection.chord]?.keys ?? null : null,
      frame: view?.link && !previewCleared ? frame : null,
      light: view?.link ? light : null,
      pressed,
      switchPos: view?.switchPos ?? 1,
      labels: editMode?.keys.map((k) => k.label) ?? [],
      recording: view?.voicePhase === "recording",
      dark,
    },
    select,
  );
  return (
    <main className="stage3d">
      <div className="canvas-host" ref={host} />
      <svg className="hl" ref={overlay}>
        <path className="hl-line" />
        <circle className="hl-dot" r="3.5" />
        <circle className="hl-end" r="3" />
      </svg>
      <nav className="rail">
        {NAV.map((n) => (
          <button
            key={n.kind}
            data-part={n.part}
            className={selection.kind === n.kind ? "on" : ""}
            onClick={() => select(n.kind === "key" ? { kind: "key", index: selection.kind === "key" ? selection.index : 0 } : ({ kind: n.kind } as Selection))}
            title={n.label}
          >
            {n.icon}
            <span>{n.label}</span>
          </button>
        ))}
        <span className="spacer" />
        <button data-part="settings" className={selection.kind === "settings" ? "on" : ""} onClick={() => select({ kind: "settings" })} title={tr("设置", "Settings")}>
          <Svg>
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </Svg>
          <span>{tr("设置", "Settings")}</span>
        </button>
      </nav>
      {toolbar}
    </main>
  );
}
