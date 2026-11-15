import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { api, errText, type Imported } from "./api";
import { Inspector, ModeBar, StatusBar, Toasts, TopBar, type ModalName } from "./components/Chrome";
import { AccountModal, DeviceInfoModal, HelpModal, ImportModal, QuitModal, VoiceModal } from "./components/Modals";
import { Onboarding } from "./components/Onboarding";
import { KeysPage, KnobEditor, LightsEditor, ModeEditor, ScreenEditor, SwitchEditor } from "./editors/Editors";
import { SettingsPage } from "./editors/Settings";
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
        <Sidebar />
        <main className="config">
          {selection.kind !== "settings" && (
          <div className="toolbar">
            <button className={editing ? "" : "primary"} onClick={() => api.setEditing(!editing)}>
              {editing ? tr("退出编辑", "Done editing") : tr("编辑配置", "Edit config")}
            </button>
            <span className="muted small">{editing ? tr("编辑中：按键盘上的键可直接选中它，按键暂不执行", "Editing: press a key on the keyboard to select it; keys don't run actions now") : tr("只读：按键由后台正常执行", "Read-only: keys run normally in the background")}</span>
            <span className="spacer" />
            <button onClick={doImport} disabled={!editing} title={editing ? "" : tr("先点「编辑配置」", "Click \"Edit config\" first")}>
              {tr("导入", "Import")}
            </button>
            <button onClick={doExport}>{tr("导出", "Export")}</button>
            <button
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
              {tr("放弃改动", "Discard changes")}
            </button>
            <button className="primary" disabled={unsynced === 0 || !view?.link || syncing} onClick={doSync} title={view?.link ? "" : tr("键盘未连接", "Keyboard not connected")}>
              {syncing ? tr("同步中…", "Syncing…") : tr(`同步到键盘${unsynced ? `（${unsynced}）` : ""}`, `Sync to keyboard${unsynced ? ` (${unsynced})` : ""}`)}
            </button>
          </div>
          )}
          <div className="page">
            {selection.kind === "key" && <KeysPage />}
            {selection.kind === "knob" && <KnobEditor />}
            {selection.kind === "switch" && <SwitchEditor />}
            {selection.kind === "lights" && <LightsEditor />}
            {selection.kind === "screen" && <ScreenEditor />}
            {selection.kind === "mode" && <ModeEditor />}
            {selection.kind === "settings" && <SettingsPage />}
          </div>
        </main>
        <Inspector openModal={setModal} />
      </div>
      <StatusBar openModal={setModal} onGuide={() => setGuide(true)} />

      {modal === "device" && <DeviceInfoModal onClose={() => setModal(null)} />}
      {modal === "account" && <AccountModal onClose={() => setModal(null)} />}
      {modal === "help" && <HelpModal onClose={() => setModal(null)} />}
      {modal === "voice" && <VoiceModal onClose={() => setModal(null)} />}
      {imported && <ImportModal path={imported.path} preview={imported.preview} onClose={() => setImported(null)} />}
      {quitAsked && <QuitModal onClose={() => setQuitAsked(false)} />}
      {guide && <Onboarding onDone={() => setGuide(false)} />}
      <Toasts />
    </div>
  );
}

const NAV: { kind: Selection["kind"]; label: string; desc: string }[] = [
  { kind: "key", label: tr("按键", "Keys"), desc: tr("9 个可编程键", "9 programmable keys") },
  { kind: "knob", label: tr("旋钮", "Knob"), desc: tr("切换工具与模型", "Switch tools and models") },
  { kind: "switch", label: tr("拨杆", "Switch"), desc: tr("三档权限", "3 permission levels") },
  { kind: "lights", label: tr("灯条", "Light bar"), desc: tr("六种状态灯效", "Lights for 6 states") },
  { kind: "screen", label: tr("屏幕", "Screen"), desc: tr("亮度与显示内容", "Brightness and content") },
  { kind: "mode", label: tr("模式", "Modes"), desc: tr("名称与语音走向", "Name and voice output") },
];

function Sidebar() {
  const { selection, select } = useApp();
  return (
    <nav className="sidebar">
      {NAV.map((n) => (
        <button
          key={n.kind}
          className={selection.kind === n.kind ? "on" : ""}
          onClick={() => select(n.kind === "key" ? { kind: "key", index: selection.kind === "key" ? selection.index : 0 } : ({ kind: n.kind } as Selection))}
        >
          <b>{n.label}</b>
          <span>{n.desc}</span>
        </button>
      ))}
      <span className="spacer" />
      <button className={`nav-settings ${selection.kind === "settings" ? "on" : ""}`} onClick={() => select({ kind: "settings" })}>
        <b>⚙ {tr("设置", "Settings")}</b>
        <span>{tr("语言、外观", "Language, appearance")}</span>
      </button>
    </nav>
  );
}
