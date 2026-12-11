import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { api, errText, type EsptoolDlProgress, type FlashMode, type FlashPlan, type FlashProgress } from "../api";
import { tr } from "../i18n";

const MODES: { id: FlashMode; label: string; hint: string }[] = [
  {
    id: "safe",
    label: tr("稳妥", "Safe"),
    hint: tr(
      "用芯片 ROM 引导程序、115200 波特率，按 64 KB 分块写，每块单独校验，掉线只重写那一块。约 3–5 分钟，USB 不稳也能刷完。",
      "Uses the chip's ROM loader at 115200 baud, writing 64 KB chunks verified one by one; a dropout only retries that chunk. About 3–5 minutes, survives an unstable USB link.",
    ),
  },
  {
    id: "fast",
    label: tr("快速", "Fast"),
    hint: tr(
      "一次写完（921600 波特率），约 30 秒。USB 不稳的板子容易中途掉线，失败后请改用稳妥方式。",
      "Writes everything in one go at 921600 baud, about 30 seconds. Boards with an unstable USB link may drop out midway; switch to Safe if it fails.",
    ),
  },
];

function size(n: number) {
  return n >= 1048576 ? `${(n / 1048576).toFixed(2)} MB` : `${(n / 1024).toFixed(1)} KB`;
}

function ProgressBar({ percent }: { percent: number }) {
  return (
    <div style={{ height: 6, borderRadius: 3, background: "var(--line)", overflow: "hidden", margin: "4px 0 6px" }}>
      <div style={{ width: `${percent}%`, height: "100%", background: "var(--accent)", transition: "width .2s" }} />
    </div>
  );
}

export function DeveloperSection() {
  const [expanded, setExpanded] = useState(false);

  // ——— esptool 下载 ———
  const [dlBusy, setDlBusy] = useState(false);
  const [dlProg, setDlProg] = useState<EsptoolDlProgress | null>(null);
  const [dlResult, setDlResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [installed, setInstalled] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);

  // ——— 固件刷写 ———
  const [path, setPath] = useState("");
  const [plan, setPlan] = useState<FlashPlan | null>(null);
  const [mode, setMode] = useState<FlashMode>("safe");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [prog, setProg] = useState<FlashProgress | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const offFlash = listen<FlashProgress>("core://flash-progress", (e) => {
      setProg(e.payload);
      setLog((l) => [...l.slice(-7), e.payload.line]);
    });
    const offDl = listen<EsptoolDlProgress>("core://esptool-dl-progress", (e) => {
      setDlProg(e.payload);
    });
    return () => {
      offFlash.then((f) => f());
      offDl.then((f) => f());
    };
  }, []);

  const refreshInstalled = () => api.esptoolStatus().then(setInstalled).catch(() => setInstalled(false));

  useEffect(() => {
    refreshInstalled();
  }, []);

  const refreshPlan = (p: string) =>
    api.flashPlan(p).then(setPlan).catch((e) => setResult({ ok: false, text: errText(e) }));

  const pick = async () => {
    const p = await open({ multiple: false, filters: [{ name: tr("固件", "Firmware"), extensions: ["bin"] }] });
    if (typeof p !== "string") return;
    setPath(p);
    setResult(null);
    setConfirming(false);
    refreshPlan(p);
  };

  const downloadEsptool = async () => {
    setDlBusy(true);
    setDlResult(null);
    setDlProg({ done: 0, total: 0, source: "" });
    try {
      await api.esptoolDownload();
      setDlResult({ ok: true, text: tr("esptool 下载完成", "esptool downloaded") });
      refreshInstalled();
      if (path) refreshPlan(path);
    } catch (e) {
      setDlResult({ ok: false, text: errText(e) });
    } finally {
      setDlBusy(false);
      setDlProg(null);
    }
  };

  const verifyEsptool = async () => {
    setToolBusy(true);
    setDlResult(null);
    try {
      const ver = await api.esptoolVerify();
      setDlResult({ ok: true, text: tr(`esptool 可用：${ver}`, `esptool works: ${ver}`) });
    } catch (e) {
      setDlResult({ ok: false, text: errText(e) });
    } finally {
      setToolBusy(false);
    }
  };

  const deleteEsptool = async () => {
    setToolBusy(true);
    setDlResult(null);
    try {
      await api.esptoolDelete();
      setDlResult({ ok: true, text: tr("esptool 已删除", "esptool deleted") });
    } catch (e) {
      setDlResult({ ok: false, text: errText(e) });
    } finally {
      setToolBusy(false);
      refreshInstalled();
      if (path) refreshPlan(path);
    }
  };

  const start = async () => {
    setConfirming(false);
    setBusy(true);
    setResult(null);
    setLog([]);
    setProg({ percent: 0, line: "" });
    try {
      await api.flashRun(path, mode);
      setResult({ ok: true, text: tr("刷写完成，键盘已重启，驱动会自动重新连接", "Done. The keyboard restarted and the driver will reconnect") });
    } catch (e) {
      setResult({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
      refreshPlan(path);
    }
  };

  const ready = !!plan && plan.problems.length === 0 && plan.parts.length > 0;
  const hint = MODES.find((m) => m.id === mode)!.hint;
  const esptoolReady = installed;

  return (
    <>
      <div className="setting">
        <div>
          <b>{tr("开发者选项", "Developer options")}</b>
          <p className="hint">{tr("把本地编译的固件刷进键盘。刷写期间驱动会暂时断开键盘。", "Flash a locally built firmware to the keyboard. The driver disconnects from the keyboard while flashing.")}</p>
        </div>
        <button onClick={() => setExpanded(!expanded)} disabled={busy || dlBusy}>
          {expanded ? tr("收起", "Hide") : tr("展开", "Show")}
        </button>
      </div>
      {expanded && (
        <>
          {/* ——— esptool 下载 ——— */}
          <div className="setting">
            <div>
              <b>{tr("刷写工具 (esptool)", "Flash tool (esptool)")}</b>
              <p className="hint">
                {esptoolReady
                  ? tr("esptool 已就绪", "esptool is ready")
                  : plan
                  ? tr(`需要下载 ${plan.esptoolAsset}`, `Need to download ${plan?.esptoolAsset}`)
                  : tr("尚未下载 esptool", "esptool is not downloaded")}
              </p>
              {dlProg && dlProg.total > 0 && (
                <>
                  <ProgressBar percent={Math.round((dlProg.done / dlProg.total) * 100)} />
                  <p className="hint" style={{ margin: 0 }}>
                    {size(dlProg.done)} / {size(dlProg.total)} · {dlProg.source}
                  </p>
                </>
              )}
              {dlProg && dlProg.total === 0 && dlProg.source && (
                <p className="hint" style={{ margin: 0 }}>{tr("连接中：", "Connecting: ")}{dlProg.source}</p>
              )}
              {dlResult && (
                <p style={{ color: dlResult.ok ? "var(--ok, var(--accent))" : "var(--bad)", margin: "6px 0 0" }}>
                  {dlResult.text}
                </p>
              )}
            </div>
            {esptoolReady && !dlBusy ? (
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={verifyEsptool} disabled={toolBusy || busy}>
                  {toolBusy ? tr("处理中…", "Working…") : tr("验证可用性", "Verify")}
                </button>
                <button onClick={deleteEsptool} disabled={toolBusy || busy}>
                  {tr("删除", "Delete")}
                </button>
              </div>
            ) : (
              <button onClick={downloadEsptool} disabled={dlBusy || busy}>
                {dlBusy ? tr("下载中…", "Downloading…") : tr("下载 esptool", "Download esptool")}
              </button>
            )}
          </div>

          {/* ——— 固件文件 ——— */}
          <div className="setting">
            <div>
              <b>{tr("固件文件", "Firmware file")}</b>
              <p className="hint" style={{ wordBreak: "break-all" }}>
                {path || tr("选 PlatformIO 编译出的 firmware.bin 时，同目录的引导程序和分区表会一起写入；其他 .bin 只写应用段（0x10000）。", "Picking PlatformIO's firmware.bin also writes the bootloader and partition table next to it; any other .bin is written to the app slot (0x10000) only.")}
              </p>
            </div>
            <button onClick={pick} disabled={busy || dlBusy}>
              {tr("选择…", "Choose…")}
            </button>
          </div>
          {plan && (
            <div className="hint" style={{ margin: "0 0 10px" }}>
              {plan.parts.map((p) => (
                <div key={p.name}>
                  <code>0x{p.offset.toString(16).padStart(5, "0")}</code> {p.name} · {size(p.size)}
                </div>
              ))}
              {plan.port && <div>{tr("串口：", "Port: ")}{plan.port}</div>}
              {plan.problems.map((p) => (
                <div key={p} style={{ color: "var(--bad)" }}>{p}</div>
              ))}
            </div>
          )}

          {/* ——— 刷写方式 ——— */}
          <div className="setting">
            <div>
              <b>{tr("刷写方式", "Flash mode")}</b>
              <p className="hint">{hint}</p>
            </div>
            <div className="seg">
              {MODES.map((m) => (
                <button key={m.id} className={mode === m.id ? "on" : ""} disabled={busy} onClick={() => setMode(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* ——— 进度 / 操作 ——— */}
          <div className="setting">
            <div>
              {prog && <ProgressBar percent={prog.percent} />}
              {log.length > 0 && (
                <pre className="hint" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0 }}>
                  {log.join("\n")}
                </pre>
              )}
              {result && (
                <p style={{ color: result.ok ? "var(--ok, var(--accent))" : "var(--bad)", margin: "6px 0 0" }}>
                  {result.text}
                </p>
              )}
              {!prog && !result && <p className="hint">{tr("刷写中途不要拔线。", "Don't unplug the cable while flashing.")}</p>}
            </div>
            {confirming ? (
              <div style={{ display: "flex", gap: 8 }}>
                <button onClick={() => setConfirming(false)}>{tr("取消", "Cancel")}</button>
                <button className="primary" onClick={start}>{tr("确认刷写", "Flash now")}</button>
              </div>
            ) : (
              <button className="primary" disabled={!ready || busy || dlBusy} onClick={() => setConfirming(true)}>
                {busy
                  ? tr(`刷写中 ${Math.round(prog?.percent ?? 0)}%`, `Flashing ${Math.round(prog?.percent ?? 0)}%`)
                  : tr("开始刷写", "Start")}
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
