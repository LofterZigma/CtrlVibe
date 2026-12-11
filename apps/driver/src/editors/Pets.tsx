import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { api, errText, type PetInfo } from "../api";
import { tr } from "../i18n";
import { useApp } from "../state";

/** 宠物导入：Codex 宠物包（文件夹 / pet.json）或单张图集，按官方 8×9 规范解析 */
export function PetSection() {
  const { draft, updateDraft } = useApp();
  const active = draft?.screen?.petId ?? "";
  const [expanded, setExpanded] = useState(false);
  const [pets, setPets] = useState<PetInfo[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [codex, setCodex] = useState<string[]>([]);
  const [path, setPath] = useState("");
  const [pending, setPending] = useState<PetInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [upload, setUpload] = useState<{ done: number; total: number } | null>(null);

  const refresh = async () => {
    const list = await api.petList().catch(() => [] as PetInfo[]);
    setPets(list);
    setCodex(await api.petCodexList().catch(() => []));
    const t: Record<string, string> = {};
    for (const p of list) t[p.id] = await api.petSheet(p.id).catch(() => "");
    setThumbs(t);
  };

  useEffect(() => {
    if (expanded) refresh();
  }, [expanded]);

  useEffect(() => {
    const unlisten = listen<{ done: number; total: number }>("core://pet-upload-progress", (ev) => {
      const { done, total } = ev.payload;
      if (total === 0) return;
      if (done >= total) {
        setUpload(null);
        setMsg({ ok: true, text: tr("宠物已同步到键盘", "Pet synced to keyboard") });
      } else {
        setUpload({ done, total });
      }
    });
    return () => { unlisten.then((f) => f()); };
  }, []);

  const inspect = async (p: string) => {
    setPath(p);
    setPending(null);
    setMsg(null);
    setBusy(true);
    try {
      setPending(await api.petInspect(p));
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const pickFolder = async () => {
    const p = await open({ directory: true, multiple: false });
    if (typeof p === "string") inspect(p);
  };
  const pickFile = async () => {
    const p = await open({ multiple: false, filters: [{ name: tr("宠物图集或 pet.json", "Spritesheet or pet.json"), extensions: ["webp", "png", "json"] }] });
    if (typeof p === "string") inspect(p);
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const info = await api.petImport(path);
      setMsg({ ok: true, text: tr(`已导入「${info.name}」`, `Imported "${info.name}"`) });
      setPending(null);
      await refresh();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (p: PetInfo) => {
    await api.petDelete(p.id).catch((e) => setMsg({ ok: false, text: errText(e) }));
    await refresh();
  };

  /** 选中这只宠物：写进配置，键盘连上时会自动推送全部帧 */
  const usePet = (id: string) => {
    updateDraft((c) => ({ ...c, screen: { ...c.screen, petId: id } }));
    setUpload(null);
    setMsg({ ok: true, text: tr("已设为键盘宠物，正在向键盘同步…", "Set as keyboard pet, syncing to keyboard…") });
  };
  const frameStyle = (url: string, scale: number): React.CSSProperties => ({
    width: 192 * scale,
    height: 208 * scale,
    backgroundImage: `url(${url})`,
    backgroundSize: `${1536 * scale}px ${2288 * scale}px`,
    backgroundPosition: "0 0",
    backgroundRepeat: "no-repeat",
    imageRendering: "auto",
    flex: "none",
  });

  return (
    <>
      <div className="setting">
        <div>
          <b>{tr("宠物", "Pets")}</b>
          <p className="hint">{tr("导入 ChatGPT / Codex 桌面端的自定义宠物（pet.json + spritesheet.webp），也可以直接选一张 8 列 × 11 行的图集。", "Import custom pets from the ChatGPT / Codex desktop app (pet.json + spritesheet.webp), or pick an 8 × 11 spritesheet directly.")}</p>
        </div>
        <button onClick={() => setExpanded(!expanded)}>{expanded ? tr("收起", "Hide") : tr("展开", "Show")}</button>
      </div>
      {expanded && (
        <>
          <div className="setting">
            <div>
              <b>{tr("导入", "Import")}</b>
              <p className="hint" style={{ wordBreak: "break-all" }}>{path || tr("选宠物文件夹，或者 pet.json / 图集文件。先预览，确认后才保存。", "Pick a pet folder, or a pet.json / spritesheet. You get a preview first; nothing is saved until you confirm.")}</p>
            </div>
            <div className="seg">
              <button onClick={pickFolder} disabled={busy}>{tr("选文件夹…", "Folder…")}</button>
              <button onClick={pickFile} disabled={busy}>{tr("选文件…", "File…")}</button>
            </div>
          </div>
          {codex.length > 0 && (
            <div className="hint" style={{ margin: "0 0 10px" }}>
              <div>{tr("在本机 Codex 里找到：", "Found in local Codex:")}</div>
              {codex.map((c) => (
                <div key={c} style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                  <code style={{ flex: 1, wordBreak: "break-all" }}>{c.split(/[\\/]/).pop()}</code>
                  <button onClick={() => inspect(c)} disabled={busy}>{tr("预览", "Preview")}</button>
                </div>
              ))}
            </div>
          )}
          {pending && (
            <div className="setting" style={{ alignItems: "flex-start" }}>
              <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                {pending.preview && <div style={frameStyle(pending.preview, 0.4)} />}
                <div>
                  <b>{pending.name}</b> <code>{pending.id}</code>
                  {pending.description && <p className="hint">{pending.description}</p>}
                  <p className="hint">{pending.states.map((s) => `${s.name} ${s.frames}`).join(" · ")}</p>
                  {pending.warnings.map((w) => (
                    <p key={w} className="hint" style={{ color: "var(--warn, #d97706)" }}>{w}</p>
                  ))}
                </div>
              </div>
              <button onClick={confirm} disabled={busy}>{tr("确认导入", "Import")}</button>
            </div>
          )}
          {upload && (
            <div style={{ margin: "4px 0" }}>
              <progress value={upload.done} max={upload.total} style={{ width: "100%" }} />
              <p className="hint" style={{ margin: "2px 0 0" }}>{tr(`正在同步宠物到键盘 ${upload.done}/${upload.total} 帧…`, `Syncing pet to keyboard ${upload.done}/${upload.total} frames…`)}</p>
            </div>
          )}
          {msg && <p className="hint" style={{ color: msg.ok ? "var(--ok)" : "var(--bad)" }}>{msg.text}</p>}
          {pets.map((p) => (
            <div key={p.id} className="setting">
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                {thumbs[p.id] && <div style={frameStyle(thumbs[p.id], 0.25)} />}
                <div>
                  <b>{p.name}</b>
                  <p className="hint">{p.description || p.id} · {p.importedAt}</p>
                </div>
              </div>
              <div className="seg">
                <button onClick={() => usePet(p.id)}>{active === p.id ? tr("使用中", "In use") : tr("用这只", "Use")}</button>
                <button onClick={() => remove(p)}>{tr("删除", "Delete")}</button>
              </div>
            </div>
          ))}
          {pets.length === 0 && <p className="hint">{tr("还没有导入宠物。", "No pets imported yet.")}</p>}
        </>
      )}
    </>
  );
}
