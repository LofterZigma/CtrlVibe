import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, errText, keyFromEvent, onMac, type Imported, type Settings, type Slot, type WhisperDlProgress } from "../api";
import { useApp } from "../state";
import { tr } from "../i18n";
import { Select } from "./Select";

const ACCEL_KEY: Record<string, string> = {
  enter: "Enter", esc: "Escape", tab: "Tab", space: "Space", backspace: "Backspace", delete: "Delete",
  up: "Up", down: "Down", left: "Left", right: "Right", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
};

/** 点击后按下组合键即可录入快捷键（不依赖按钮焦点，Mac 上点击按钮不会获得焦点） */
function HotkeyInput({ value, disabled, onChange }: { value: string; disabled?: boolean; onChange: (v: string) => void }) {
  const [rec, setRec] = useState(false);
  useEffect(() => {
    if (!rec) return;
    // 单独按一个修饰键（如 Command）：按下期间没按过别的键，松开时录入
    let lone: string | null = null;
    const MOD_ONLY = ["Meta", "Control", "Alt", "Shift"];
    const up = (e: KeyboardEvent) => {
      if (lone && e.key === lone) {
        e.preventDefault();
        e.stopPropagation();
        onChange(lone);
        setRec(false);
      }
      lone = null;
    };
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)) {
        setRec(false);
        return;
      }
      const k = keyFromEvent(e);
      if (!k) {
        // 只按下了修饰键：若之后没有别的键，松开时作为单修饰键快捷键
        if (MOD_ONLY.includes(e.key) && !e.repeat) lone = lone === null && !(e.ctrlKey && e.key !== "Control") ? e.key : null;
        return;
      }
      lone = null;
      const mods: string[] = [];
      if (onMac()) {
        if (e.metaKey) mods.push("CommandOrControl");
        if (e.ctrlKey) mods.push("Control");
      } else {
        if (e.ctrlKey) mods.push("CommandOrControl");
        if (e.metaKey) mods.push("Super");
      }
      if (e.altKey) mods.push("Alt");
      if (e.shiftKey) mods.push("Shift");
      onChange([...mods, ACCEL_KEY[k] ?? k.toUpperCase()].join("+")); // 允许单键（如 F8）
      setRec(false);
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
    };
  }, [rec, onChange]);
  return (
    <button type="button" className={rec ? "on" : ""} disabled={disabled} onClick={() => setRec((r) => !r)} onBlur={() => setRec(false)}>
      {rec ? tr("请按下组合键…（Esc 取消）", "Press a combo… (Esc to cancel)") : value || tr("点击录入", "Click to record")}
    </button>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""}`} role="dialog" aria-label={title}>
        <header>
          <h2>{title}</h2>
          <button className="icon" onClick={onClose} aria-label={tr("关闭", "Close")}>
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function DeviceInfoModal({ onClose }: { onClose: () => void }) {
  const { view } = useApp();
  const d = view?.device;
  return (
    <Modal title={tr("设备信息", "Device info")} onClose={onClose}>
      {d && view?.link ? (
        <dl className="kv">
          <dt>{tr("型号", "Model")}</dt>
          <dd>{d.model}</dd>
          <dt>{tr("序列号", "Serial number")}</dt>
          <dd className="mono">{d.deviceId}</dd>
          <dt>{tr("固件版本", "Firmware")}</dt>
          <dd className="mono">{d.fw}</dd>
          <dt>{tr("硬件版本", "Hardware")}</dt>
          <dd className="mono">{d.hw}</dd>
          <dt>{tr("连接方式", "Connection")}</dt>
          <dd>{view.link === "usb" ? "USB" : tr("蓝牙", "Bluetooth")}</dd>
          <dt>{tr("电量", "Battery")}</dt>
          <dd>
            {view.battery.level}% {view.battery.charging ? tr("（充电中）", " (charging)") : ""}
          </dd>
          <dt>{tr("键盘里的配置", "Config on keyboard")}</dt>
          <dd>
            rev {d.configRev} {view.deviceRevOk ? tr("· 与当前生效配置一致", "· matches the active config") : tr("· 与当前生效配置不一致，正在写入", "· differs from the active config, writing")}
          </dd>
          <dt>{tr("连接时间", "Connected at")}</dt>
          <dd>{d.connectedAt}</dd>
        </dl>
      ) : (
        <p className="muted">{tr("键盘未连接。插上 USB 线或打开键盘蓝牙，10 秒内会自动连上。", "Keyboard not connected. Plug in USB or turn on Bluetooth; it connects within 10 seconds.")}</p>
      )}
      <p className="hint">{tr("固件在线升级本期不提供。", "Online firmware updates are not available in this version.")}</p>
    </Modal>
  );
}

const POLISH_VENDORS = [
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  { name: "通义千问（百炼）", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-flash" },
  { name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2-turbo-preview" },
  { name: "智谱", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.5-flash" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { name: tr("自定义", "Custom"), baseUrl: "", model: "" },
];

export function AccountModal({ onClose }: { onClose: () => void }) {
  const { settings, setSettingsLocal, voice, refreshVoice, toast } = useApp();
  const [vendor, setVendor] = useState(settings?.polish.vendor ?? "DeepSeek");
  const [baseUrl, setBaseUrl] = useState(settings?.polish.baseUrl ?? "");
  const [model, setModel] = useState(settings?.polish.model ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const loggedIn = voice?.keys.polish;
  if (!settings) return null;
  return (
    <Modal title={tr("账号 · 云整理", "Account · Cloud polish")} onClose={onClose}>
      <p className="hint">
        {tr("云整理用你自己的模型服务（OpenAI 兼容接口）。密钥存在系统钥匙串里，不写进配置文件，也不会被导出。未登录或整理失败时，语音输入写入原始转写文字。", "Cloud polish uses your own model service (OpenAI-compatible API). The key is stored in the system keychain, never in config files or exports. When not signed in or polishing fails, the raw transcript is typed.")}
      </p>
      <div className="row">
        <span className="label">{tr("服务商", "Provider")}</span>
        <Select
          value={POLISH_VENDORS.some((v) => v.name === vendor) ? vendor : tr("自定义", "Custom")}
          onChange={(e) => {
            const v = POLISH_VENDORS.find((x) => x.name === e.target.value)!;
            setVendor(v.name);
            if (v.baseUrl) {
              setBaseUrl(v.baseUrl);
              setModel(v.model);
            }
          }}
        >
          {POLISH_VENDORS.map((v) => (
            <option key={v.name}>{v.name}</option>
          ))}
        </Select>
      </div>
      <div className="row">
        <span className="label">{tr("接口地址", "Base URL")}</span>
        <input className="grow" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />
      </div>
      <div className="row">
        <span className="label">{tr("模型", "Model")}</span>
        <input className="grow" value={model} onChange={(e) => setModel(e.target.value)} />
      </div>
      <div className="row">
        <span className="label">{tr("密钥", "API key")}</span>
        <input
          className="grow"
          type="password"
          value={key}
          autoComplete="off"
          placeholder={loggedIn ? tr("已保存（留空则沿用）", "Saved (leave empty to keep)") : "sk-…"}
          onChange={(e) => setKey(e.target.value)}
        />
      </div>
      <div className="row gap-top">
        <button
          className="primary"
          disabled={busy || !baseUrl || !model || (!key && !loggedIn)}
          onClick={async () => {
            setBusy(true);
            try {
              const s = await api.login(vendor, baseUrl.trim(), model.trim(), key);
              setSettingsLocal(s);
              setKey("");
              refreshVoice();
              toast("ok", tr("登录成功，云整理已开启", "Signed in; cloud polish is on"));
            } catch (e) {
              toast("error", errText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? tr("验证中…", "Verifying…") : loggedIn ? tr("保存并重新验证", "Save and verify again") : tr("验证并登录", "Verify and sign in")}
        </button>
        {loggedIn && (
          <button
            onClick={async () => {
              try {
                setSettingsLocal(await api.logout());
                refreshVoice();
                toast("info", tr("已退出登录", "Signed out"));
              } catch (e) {
                toast("error", errText(e));
              }
            }}
          >
            {tr("退出登录", "Sign out")}
          </button>
        )}
        <span className="spacer" />
        <span className={loggedIn ? "good" : "muted"}>{loggedIn ? tr(`已登录${settings.polish.verifiedAt ? ` · ${settings.polish.verifiedAt}` : ""}`, `Signed in${settings.polish.verifiedAt ? ` · ${settings.polish.verifiedAt}` : ""}`) : tr("未登录", "Not signed in")}</span>
      </div>
    </Modal>
  );
}

function KeyField({ slot, has, onSaved }: { slot: Slot; has: boolean; onSaved: () => void }) {
  const { toast } = useApp();
  const [v, setV] = useState("");
  return (
    <div className="row">
      <span className="label">{tr("密钥", "API key")}</span>
      <input className="grow" type="password" autoComplete="off" value={v} placeholder={has ? tr("已保存（输入新值可替换）", "Saved (enter a new value to replace)") : tr("填入你自己的模型密钥", "Your own model API key")} onChange={(e) => setV(e.target.value)} />
      <button
        disabled={!v}
        onClick={async () => {
          try {
            await api.setSecret(slot, v);
            setV("");
            onSaved();
            toast("ok", tr("密钥已保存到系统钥匙串", "Key saved to the system keychain"));
          } catch (e) {
            toast("error", errText(e));
          }
        }}
      >
        {tr("保存", "Save")}
      </button>
      {has && (
        <button
          onClick={async () => {
            await api.clearSecret(slot);
            onSaved();
          }}
        >
          {tr("清除", "Clear")}
        </button>
      )}
    </div>
  );
}

const ASR_PRESETS = [
  { name: tr("智谱 GLM-ASR", "Zhipu GLM-ASR"), baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-asr" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" },
  { name: tr("硅基流动 SenseVoice", "SiliconFlow SenseVoice"), baseUrl: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall" },
  { name: "Groq Whisper", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3" },
];

const NATIVE_PRESETS = [
  { name: "Gemini", provider: "gemini" as const, baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash" },
  { name: tr("OpenAI 音频", "OpenAI audio"), provider: "openaiAudio" as const, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-audio-preview" },
];

/** 录音页里的识别设置表单：来源沿用当前设置，改完点保存一次写入 */
export function VoiceForm({ onDone }: { onDone: () => void }) {
  const { settings, saveSettings, voice, refreshVoice, permOk, permWhy } = useApp();
  const [s, setS] = useState<Settings | null>(settings);
  const [dlModel, setDlModel] = useState<"ggml-tiny" | "ggml-base">("ggml-tiny");
  const [dlBusy, setDlBusy] = useState(false);
  const [dlPct, setDlPct] = useState(0);
  const [dlSource, setDlSource] = useState("");
  const [dlMsg, setDlMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [have, setHave] = useState<Record<string, boolean>>({});
  const refreshModels = () => api.whisperModels().then((l) => setHave(Object.fromEntries(l.map((m) => [m.name, m.installed])))).catch(() => {});
  useEffect(() => {
    refreshModels();
  }, []);
  const unlistenRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let cancelled = false;
    listen<WhisperDlProgress>("core://whisper-dl-progress", (ev) => {
      if (cancelled) return;
      const p = ev.payload;
      setDlSource(new URL(p.source).hostname);
      setDlPct(p.total > 0 ? Math.round((p.done / p.total) * 100) : 0);
    }).then((unlisten) => {
      if (cancelled) unlisten();
      else unlistenRef.current = unlisten;
    });
    return () => {
      cancelled = true;
      unlistenRef.current?.();
    };
  }, []);

  if (!s) return null;
  const v = s.voice;
  const setV = (patch: Partial<Settings["voice"]>) => setS({ ...s, voice: { ...v, ...patch } });

  const startDownload = async () => {
    setDlBusy(true);
    setDlMsg(null);
    setDlPct(0);
    setDlSource("");
    try {
      const path = await api.whisperModelDownload(dlModel);
      setV({ offline: { ...v.offline, modelPath: path } });
      setDlMsg({ ok: true, text: tr(`已下载到 ${path}`, `Saved to ${path}`) });
      refreshModels();
    } catch (e) {
      setDlMsg({ ok: false, text: errText(e) });
    } finally {
      setDlBusy(false);
      setDlPct(0);
    }
  };

  const removeModel = async () => {
    try {
      await api.whisperModelDelete(dlModel);
      setDlMsg({ ok: true, text: tr("已删除", "Deleted") });
      if (v.offline.modelPath.replace(/\\/g, "/").endsWith(`/${dlModel}.bin`)) setV({ offline: { ...v.offline, modelPath: "" } });
    } catch (e) {
      setDlMsg({ ok: false, text: errText(e) });
    }
    refreshModels();
  };

  const pick = async (field: "modelPath") => {
    const p = await open({ multiple: false, directory: false });
    if (typeof p === "string") setV({ offline: { ...v.offline, [field]: p } });
  };
  return (
    <div className="voice-form">
      {v.source === "ime" ? (
        <div className="group">
          <p className="hint">
            {tr("用微信输入法或豆包输入法说话得到文字，选中这段文字后按快捷键（或键盘上的 Record 键），本软件整理后替换原文。整理失败或未登录时保留原文。", "Dictate with WeChat or Doubao input method, select the text, then press the shortcut (or the Record key). CtrlVibe polishes it and replaces the selection. If polishing fails or you are not signed in, the original stays.")}
          </p>
          <div className="row">
            <span className="label">{tr("输入法", "Input method")}</span>
            <Select value={v.ime.app} onChange={(e) => setV({ ime: { ...v.ime, app: e.target.value as "wechat" | "doubao" } })}>
              <option value="wechat">{tr("微信输入法", "WeChat IME")}</option>
              <option value="doubao">{tr("豆包输入法", "Doubao IME")}</option>
            </Select>
          </div>
          <div className="row">
            <span className="label">{tr("整理快捷键", "Polish shortcut")}</span>
            <HotkeyInput
              value={v.ime.hotkey}
              disabled={!permOk("inputMonitoring")}
              onChange={(h) => setV({ ime: { ...v.ime, hotkey: h } })}
            />
            {!permOk("inputMonitoring") && <span className="bad">{permWhy("inputMonitoring")}{tr("，快捷键不可用", "; shortcut unavailable")}</span>}
          </div>
          <p className="hint">{tr("点击上面的按钮后直接按键：可以是单个键（如 F8）、组合键，或单独按一下 Command / Ctrl / Alt / Shift 再松开。CommandOrControl 在 Windows 上是 Ctrl，macOS 上是 ⌘。", "Click the button, then press a single key (e.g. F8), a combo, or just tap Command / Ctrl / Alt / Shift alone. CommandOrControl is Ctrl on Windows and ⌘ on macOS.")}</p>
        </div>
      ) : (
        <fieldset className="group">
          <p className="hint">{tr("基于开源项目 SpeakMore 实现（github.com/zephyr4123/speakmore）。由本软件直接录音并转成文字，填入你自己的模型密钥即可使用。", "Based on the open-source SpeakMore project (github.com/zephyr4123/speakmore). CtrlVibe records and transcribes directly; add your own model key to use it.")}</p>
          <div className="seg">
            <button className={v.method === "native" ? "on" : ""} onClick={() => setV({ method: "native" })}>
              {tr("直出", "Direct")}
            </button>
            <button className={v.method === "hybrid" ? "on" : ""} onClick={() => setV({ method: "hybrid" })}>
              {tr("转写后整理", "Transcribe + polish")}
            </button>
            <button className={v.method === "offline" ? "on" : ""} onClick={() => setV({ method: "offline" })}>
              {tr("本机离线", "On-device")}
            </button>
          </div>
          {v.method === "native" && (
            <>
              <p className="hint">{tr("录音直接发给能收音频的模型，一步出成品文字。需要该服务的密钥。直出失败时，若也配置了转写服务，会写入原始转写。", "The recording goes straight to an audio-capable model that returns finished text. Needs that service's key. If it fails and a transcription service is set up, the raw transcript is typed.")}</p>
              <div className="row">
                <span className="label">{tr("服务", "Service")}</span>
                <Select
                  value={NATIVE_PRESETS.find((p) => p.baseUrl === v.native.baseUrl)?.name ?? ""}
                  onChange={(e) => {
                    const p = NATIVE_PRESETS.find((x) => x.name === e.target.value);
                    if (p) setV({ native: { provider: p.provider, baseUrl: p.baseUrl, model: p.model } });
                  }}
                >
                  <option value="">{tr("自定义", "Custom")}</option>
                  {NATIVE_PRESETS.map((p) => (
                    <option key={p.name}>{p.name}</option>
                  ))}
                </Select>
                <Select value={v.native.provider} onChange={(e) => setV({ native: { ...v.native, provider: e.target.value as "gemini" | "openaiAudio" } })}>
                  <option value="gemini">{tr("Gemini 接口", "Gemini API")}</option>
                  <option value="openaiAudio">{tr("OpenAI 兼容音频接口", "OpenAI-compatible audio API")}</option>
                </Select>
              </div>
              <div className="row">
                <span className="label">{tr("接口地址", "Base URL")}</span>
                <input className="grow" value={v.native.baseUrl} onChange={(e) => setV({ native: { ...v.native, baseUrl: e.target.value } })} />
              </div>
              <div className="row">
                <span className="label">{tr("模型", "Model")}</span>
                <input className="grow" value={v.native.model} onChange={(e) => setV({ native: { ...v.native, model: e.target.value } })} />
              </div>
              <KeyField slot="native" has={!!voice?.keys.native} onSaved={refreshVoice} />
            </>
          )}
          {(v.method === "hybrid" || v.method === "native") && (
            <>
              {v.method === "native" && <h3>{tr("转写服务（可选，直出失败时使用）", "Transcription service (optional, used when Direct fails)")}</h3>}
              {v.method === "hybrid" && <p className="hint">{tr("录音先发给转写服务（OpenAI 兼容的 /audio/transcriptions）得到原文，再交给「云整理」的文字模型整理。", "The recording goes to a transcription service (OpenAI-compatible /audio/transcriptions), then the text is polished by the cloud polish model.")}</p>}
              <div className="row">
                <span className="label">{tr("转写服务", "Transcription")}</span>
                <Select
                  value={ASR_PRESETS.find((p) => p.baseUrl === v.asr.baseUrl && p.model === v.asr.model)?.name ?? ""}
                  onChange={(e) => {
                    const p = ASR_PRESETS.find((x) => x.name === e.target.value);
                    if (p) setV({ asr: { ...v.asr, baseUrl: p.baseUrl, model: p.model } });
                  }}
                >
                  <option value="">{tr("自定义", "Custom")}</option>
                  {ASR_PRESETS.map((p) => (
                    <option key={p.name}>{p.name}</option>
                  ))}
                </Select>
              </div>
              <div className="row">
                <span className="label">{tr("接口地址", "Base URL")}</span>
                <input className="grow" value={v.asr.baseUrl} onChange={(e) => setV({ asr: { ...v.asr, baseUrl: e.target.value } })} />
              </div>
              <div className="row">
                <span className="label">{tr("模型", "Model")}</span>
                <input value={v.asr.model} onChange={(e) => setV({ asr: { ...v.asr, model: e.target.value } })} />
                <span className="label">{tr("语言", "Language")}</span>
                <input className="narrow" value={v.asr.language} onChange={(e) => setV({ asr: { ...v.asr, language: e.target.value } })} placeholder="zh" />
              </div>
              <KeyField slot="asr" has={!!voice?.keys.asr} onSaved={refreshVoice} />
            </>
          )}
          {v.method === "offline" && (
            <>
              <p className="hint">{tr("用本机的 whisper.cpp 转写，录音不离开电脑。软件已内置转写引擎，只需要下载一个模型文件，下载完就能用。开着云整理时，转写结果会再交给云整理。", "Transcribes with the built-in whisper.cpp engine; audio never leaves the computer. Just download a model file and it is ready to use. With cloud polish on, the transcript is polished afterwards.")}</p>
              <div className="row">
                <span className="label">{tr("模型", "Model")}</span>
                <input className="grow" value={v.offline.modelPath} placeholder={tr("留空则自动使用下载好的模型", "Empty = use the downloaded model")} onChange={(e) => setV({ offline: { ...v.offline, modelPath: e.target.value } })} />
                <button onClick={() => pick("modelPath")}>{tr("浏览…", "Browse…")}</button>
              </div>
              <div className="row">
                <span className="label">{tr("一键下载", "Download model")}</span>
                <Select
                  value={dlModel}
                  onChange={(e) => setDlModel(e.target.value as "ggml-tiny" | "ggml-base")}
                  disabled={dlBusy}
                >
                  <option value="ggml-tiny">{tr("tiny（75 MB，速度快）", "tiny (75 MB, fast)")}</option>
                  <option value="ggml-base">{tr("base（142 MB，中文更准）", "base (142 MB, better Chinese)")}</option>
                </Select>
                {have[dlModel] && !dlBusy ? (
                  <>
                    <span className="ok">{tr("已下载 ✓", "Downloaded ✓")}</span>
                    <button onClick={removeModel}>{tr("删除", "Delete")}</button>
                  </>
                ) : (
                  <button onClick={startDownload} disabled={dlBusy}>
                    {dlBusy ? tr(`${dlPct}%${dlSource ? ` · ${dlSource}` : ""}`, `${dlPct}%${dlSource ? ` · ${dlSource}` : ""}`) : tr("下载", "Download")}
                  </button>
                )}
              </div>
              {dlBusy && dlPct > 0 && (
                <progress value={dlPct} max={100} style={{ width: "100%", margin: "2px 0 4px" }} />
              )}
              {dlMsg && <p className="hint" style={{ color: dlMsg.ok ? "var(--ok)" : "var(--bad)" }}>{dlMsg.text}</p>}
              <div className="row">
                <span className="label">{tr("语言", "Language")}</span>
                <input className="narrow" value={v.offline.language} onChange={(e) => setV({ offline: { ...v.offline, language: e.target.value } })} />
              </div>
            </>
          )}
          <h3>{tr("Record 键", "Record key")}</h3>
          <div className="row">
            <span className="label">{tr("按住判定", "Hold threshold")}</span>
            <input type="number" min={150} max={2000} step={50} value={v.holdMs} onChange={(e) => setV({ holdMs: Number(e.target.value) })} />
            <span className="muted">{tr("毫秒以上算「按住说话」，更短算「按一下开始、再按一下结束」", "ms or longer counts as hold-to-talk; shorter is press-to-start, press-to-stop")}</span>
          </div>
          <div className="row">
            <span className="label">{tr("最长录音", "Max recording")}</span>
            <input type="number" min={10} max={600} value={v.maxSecs} onChange={(e) => setV({ maxSecs: Number(e.target.value) })} />
            <span className="muted">{tr("秒", "s")}</span>
          </div>
        </fieldset>
      )}
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onDone}>{tr("取消", "Cancel")}</button>
        <button
          className="primary"
          onClick={async () => {
            await saveSettings(s);
            onDone();
          }}
        >
          {tr("保存", "Save")}
        </button>
      </div>
    </div>
  );
}

export function ImportModal({ path, preview, onClose }: { path: string; preview: Imported; onClose: () => void }) {
  const { reloadConfig, toast, refreshVoice, setSettingsLocal } = useApp();
  return (
    <Modal title={tr("导入配置", "Import config")} onClose={onClose}>
      <p>
        {preview.legacy ? tr(`这是旧版 v${preview.sourceVersion} 的 .ckf 文件，已转换成当前格式。`, `This is a legacy v${preview.sourceVersion} .ckf file, converted to the current format.`) : tr(`CtrlVibe v${preview.sourceVersion} 配置文件。`, `CtrlVibe v${preview.sourceVersion} config file.`)}
        {tr("包含", " Contains ")} {preview.config.modes.length} {tr("个模式：", " modes: ")}{preview.config.modes.map((m) => m.name).join("、")}。
      </p>
      {preview.notes.length > 0 && (
        <ul className="notes">
          {preview.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      {preview.external.length > 0 && (
        <div className="banner warn">
          <p>{tr("这个文件里有会启动程序或打开网址的按键，确认来源可信再导入：", "This file has keys that launch programs or open URLs. Import only if you trust its source:")}</p>
          <ul className="mono small">
            {preview.external.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="hint">{tr("导入会替换当前的草稿配置，点「同步到键盘」后生效。", "Importing replaces the current draft; it takes effect after \"Sync to keyboard\".")}</p>
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onClose}>{tr("取消", "Cancel")}</button>
        <button
          className="primary"
          onClick={async () => {
            try {
              const n = await api.importApply(path);
              await reloadConfig();
              setSettingsLocal(await api.settings());
              refreshVoice();
              toast("ok", tr(`已导入，${n} 项改动待同步`, `Imported; ${n} changes to sync`));
              onClose();
            } catch (e) {
              toast("error", errText(e));
            }
          }}
        >
          {tr("导入", "Import")}
        </button>
      </div>
    </Modal>
  );
}

export function QuitModal({ onClose }: { onClose: () => void }) {
  const { view, toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={tr("退出 CtrlVibe", "Quit CtrlVibe")} onClose={onClose}>
      <p>
        {tr("还有", "There are ")} <b>{view?.unsynced}</b> {tr("项改动没有同步到键盘。退出后草稿会保留在本地，下次打开还在。", " changes not synced to the keyboard. The draft is kept locally for next time.")}
      </p>
      <p className="hint">{tr("退出后键盘的按键、旋钮和语音键都不再工作；只想关窗口的话，点窗口的关闭按钮即可缩到托盘。", "After quitting, keys, knob and voice stop working. To just hide the window, use the close button; it stays in the tray.")}</p>
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onClose}>{tr("取消", "Cancel")}</button>
        <button onClick={() => api.quit()}>{tr("不同步，直接退出", "Quit without syncing")}</button>
        <button
          className="primary"
          disabled={!view?.link || busy}
          title={view?.link ? "" : tr("键盘未连接", "Keyboard not connected")}
          onClick={async () => {
            setBusy(true);
            try {
              await api.sync();
              await api.quit();
            } catch (e) {
              toast("error", errText(e));
              setBusy(false);
            }
          }}
        >
          {tr("同步后退出", "Sync and quit")}
        </button>
      </div>
    </Modal>
  );
}

export function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title={tr("帮助", "Help")} onClose={onClose} wide>
      <div className="help">
        <h3>{tr("日常使用", "Everyday use")}</h3>
        <ul>
          <li>{tr("插上 USB 线自动识别；拔线后自动切到蓝牙；断线后自动重连。", "Plugging in USB is detected automatically; unplugging switches to Bluetooth; dropped links reconnect.")}</li>
          <li>{tr("关掉窗口只是缩到托盘（macOS 是菜单栏图标），键盘照常可用。托盘菜单里可以设置开机自启。", "Closing the window keeps CtrlVibe in the tray (menu bar on macOS) and the keyboard keeps working. Start at login is in the tray menu.")}</li>
          <li>{tr("旋钮：转动切换 AI 工具；按下进入当前工具，转动切换模型；再按一下退出。", "Knob: turn to switch AI tools; press to enter the tool and turn to switch models; press again to exit.")}</li>
          <li>{tr("拨杆三档对应三种权限档位，每档有自己的灯色和一组动作。", "The three switch positions are three permission levels, each with its own light color and actions.")}</li>
          <li>{tr("Record 键：按一下开始说话、再按一下结束；也可以按住说话、松手结束。整理后的文字用粘贴方式写到光标处。", "Record key: press to start and again to stop, or hold to talk and release. The polished text is pasted at the cursor.")}</li>
        </ul>
        <h3>{tr("修改配置", "Changing the config")}</h3>
        <ul>
          <li>{tr("点「编辑配置」后界面临时接管键盘：按键盘上的键会在界面上选中对应部件，不执行动作；退出编辑后归还。", "\"Edit config\" lets the window take over the keyboard: pressing a key selects it here instead of running it. Control returns when you finish.")}</li>
          <li>{tr("改动先存在本地草稿，底部显示未同步条数；点「同步到键盘」才生效并写入设备。", "Changes go to a local draft and the status bar counts them; they take effect after \"Sync to keyboard\".")}</li>
          <li>{tr("「导出」生成 .ckf 文件（不含密钥），「导入」支持当前格式和旧版 .ckf。", "\"Export\" writes a .ckf file (no keys); \"Import\" reads the current and legacy .ckf formats.")}</li>
        </ul>
        <h3>{tr("灯效", "Lights")}</h3>
        <p>{tr("六种状态：空闲、处理中、完成、错误、录音中、低电。在灯条配置里设置颜色和效果。", "Six states: idle, processing, done, error, recording, low battery. Set color and effect under Light bar.")}</p>
        <h3>{tr("没有硬件时", "Without hardware")}</h3>
        <p>{tr("运行「CtrlVibe K9 模拟器」，它模拟键盘的 USB 和蓝牙两条链路，驱动会像连接真键盘一样连上它。", "Run the CtrlVibe K9 Simulator. It simulates the USB and Bluetooth links, and the driver connects to it like a real keyboard.")}</p>
      </div>
    </Modal>
  );
}
