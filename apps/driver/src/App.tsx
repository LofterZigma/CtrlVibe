import { open, save } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { api, errText, type Imported } from "./api";
import { Inspector, ModeBar, StatusBar, Toasts, TopBar, type ModalName } from "./components/Chrome";
import { DeviceView } from "./components/Device";
import { AccountModal, DeviceInfoModal, HelpModal, ImportModal, QuitModal, VoiceModal } from "./components/Modals";
import { Onboarding } from "./components/Onboarding";
import { KeyEditor, KnobEditor, LightsEditor, ModeEditor, ScreenEditor, SwitchEditor } from "./editors/Editors";
import { AppProvider, useApp } from "./state";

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
      toast("ok", "已同步到键盘");
    } catch (e) {
      toast("error", errText(e));
    } finally {
      setSyncing(false);
    }
  };

  const doExport = async () => {
    const path = await save({ defaultPath: "CtrlVibe.ckf", filters: [{ name: "CtrlVibe 配置", extensions: ["ckf"] }] });
    if (!path) return;
    try {
      await api.exportConfig(path);
      toast("ok", "已导出（不含密钥）");
    } catch (e) {
      toast("error", errText(e));
    }
  };

  const doImport = async () => {
    const path = await open({ multiple: false, filters: [{ name: "CtrlVibe 配置", extensions: ["ckf", "json", "ini", "txt"] }] });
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
        <main className="config">
          <div className="config-head">
            <button className={editing ? "primary" : "accent"} onClick={() => api.setEditing(!editing)}>
              {editing ? "退出编辑" : "编辑配置"}
            </button>
            <span className="muted small">
              {editing ? "界面已接管键盘：按键盘上的键可以直接选中它" : "现在由后台控制键盘，按键会正常执行"}
            </span>
            <span className="spacer" />
            <button onClick={doImport} disabled={!editing} title={editing ? "" : "先点「编辑配置」"}>
              导入
            </button>
            <button onClick={doExport}>导出</button>
            <button
              disabled={unsynced === 0}
              onClick={async () => {
                try {
                  replaceDraft(await api.revertDraft());
                  toast("info", "已放弃未同步的改动");
                } catch (e) {
                  toast("error", errText(e));
                }
              }}
            >
              放弃改动
            </button>
            <button className="primary" disabled={unsynced === 0 || !view?.link || syncing} onClick={doSync} title={view?.link ? "" : "键盘未连接"}>
              {syncing ? "同步中…" : `同步到键盘${unsynced ? `（${unsynced}）` : ""}`}
            </button>
          </div>
          <DeviceView />
          <div className="editor-wrap">
            {selection.kind === "key" && <KeyEditor index={selection.index} />}
            {selection.kind === "knob" && <KnobEditor />}
            {selection.kind === "switch" && <SwitchEditor />}
            {selection.kind === "lights" && <LightsEditor />}
            {selection.kind === "screen" && <ScreenEditor />}
            {selection.kind === "mode" && <ModeEditor />}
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
