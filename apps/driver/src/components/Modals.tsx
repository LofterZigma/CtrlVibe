import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState, type ReactNode } from "react";
import { api, errText, type Imported, type Settings, type Slot } from "../api";
import { useApp } from "../state";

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
          <button className="icon" onClick={onClose} aria-label="关闭">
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
    <Modal title="设备信息" onClose={onClose}>
      {d && view?.link ? (
        <dl className="kv">
          <dt>型号</dt>
          <dd>{d.model}</dd>
          <dt>序列号</dt>
          <dd className="mono">{d.deviceId}</dd>
          <dt>固件版本</dt>
          <dd className="mono">{d.fw}</dd>
          <dt>硬件版本</dt>
          <dd className="mono">{d.hw}</dd>
          <dt>连接方式</dt>
          <dd>{view.link === "usb" ? "USB" : "蓝牙"}</dd>
          <dt>电量</dt>
          <dd>
            {view.battery.level}% {view.battery.charging ? "（充电中）" : ""}
          </dd>
          <dt>键盘里的配置</dt>
          <dd>
            rev {d.configRev} {view.deviceRevOk ? "· 与当前生效配置一致" : "· 与当前生效配置不一致，正在写入"}
          </dd>
          <dt>连接时间</dt>
          <dd>{d.connectedAt}</dd>
        </dl>
      ) : (
        <p className="muted">键盘未连接。插上 USB 线或打开键盘蓝牙，10 秒内会自动连上。</p>
      )}
      <p className="hint">固件在线升级本期不提供。</p>
    </Modal>
  );
}

const POLISH_VENDORS = [
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  { name: "通义千问（百炼）", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-flash" },
  { name: "Kimi", baseUrl: "https://api.moonshot.cn/v1", model: "kimi-k2-turbo-preview" },
  { name: "智谱", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4.5-flash" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { name: "自定义", baseUrl: "", model: "" },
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
    <Modal title="账号 · 云整理" onClose={onClose}>
      <p className="hint">
        云整理用你自己的模型服务（OpenAI 兼容接口）。密钥存在系统钥匙串里，不写进配置文件，也不会被导出。未登录或整理失败时，语音输入写入原始转写文字。
      </p>
      <div className="row">
        <span className="label">服务商</span>
        <select
          value={POLISH_VENDORS.some((v) => v.name === vendor) ? vendor : "自定义"}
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
        </select>
      </div>
      <div className="row">
        <span className="label">接口地址</span>
        <input className="grow" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />
      </div>
      <div className="row">
        <span className="label">模型</span>
        <input className="grow" value={model} onChange={(e) => setModel(e.target.value)} />
      </div>
      <div className="row">
        <span className="label">密钥</span>
        <input
          className="grow"
          type="password"
          value={key}
          autoComplete="off"
          placeholder={loggedIn ? "已保存（留空则沿用）" : "sk-…"}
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
              toast("ok", "登录成功，云整理已开启");
            } catch (e) {
              toast("error", errText(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "验证中…" : loggedIn ? "保存并重新验证" : "验证并登录"}
        </button>
        {loggedIn && (
          <button
            onClick={async () => {
              try {
                setSettingsLocal(await api.logout());
                refreshVoice();
                toast("info", "已退出登录");
              } catch (e) {
                toast("error", errText(e));
              }
            }}
          >
            退出登录
          </button>
        )}
        <span className="spacer" />
        <span className={loggedIn ? "good" : "muted"}>{loggedIn ? `已登录${settings.polish.verifiedAt ? ` · ${settings.polish.verifiedAt}` : ""}` : "未登录"}</span>
      </div>
    </Modal>
  );
}

function KeyField({ slot, has, onSaved }: { slot: Slot; has: boolean; onSaved: () => void }) {
  const { toast } = useApp();
  const [v, setV] = useState("");
  return (
    <div className="row">
      <span className="label">密钥</span>
      <input className="grow" type="password" autoComplete="off" value={v} placeholder={has ? "已保存（输入新值可替换）" : "填入你自己的模型密钥"} onChange={(e) => setV(e.target.value)} />
      <button
        disabled={!v}
        onClick={async () => {
          try {
            await api.setSecret(slot, v);
            setV("");
            onSaved();
            toast("ok", "密钥已保存到系统钥匙串");
          } catch (e) {
            toast("error", errText(e));
          }
        }}
      >
        保存
      </button>
      {has && (
        <button
          onClick={async () => {
            await api.clearSecret(slot);
            onSaved();
          }}
        >
          清除
        </button>
      )}
    </div>
  );
}

const ASR_PRESETS = [
  { name: "智谱 GLM-ASR", baseUrl: "https://open.bigmodel.cn/api/paas/v4", model: "glm-asr" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini-transcribe" },
  { name: "硅基流动 SenseVoice", baseUrl: "https://api.siliconflow.cn/v1", model: "FunAudioLLM/SenseVoiceSmall" },
  { name: "Groq Whisper", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3" },
];

const NATIVE_PRESETS = [
  { name: "Gemini", provider: "gemini" as const, baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash" },
  { name: "OpenAI 音频", provider: "openaiAudio" as const, baseUrl: "https://api.openai.com/v1", model: "gpt-4o-audio-preview" },
];

export function VoiceModal({ onClose }: { onClose: () => void }) {
  const { settings, saveSettings, voice, refreshVoice, permOk, permWhy } = useApp();
  const [s, setS] = useState<Settings | null>(settings);
  if (!s) return null;
  const v = s.voice;
  const setV = (patch: Partial<Settings["voice"]>) => setS({ ...s, voice: { ...v, ...patch } });
  const internalOk = permOk("microphone") && permOk("speechRecognition");
  const pick = async (field: "exePath" | "modelPath") => {
    const p = await open({ multiple: false, directory: false });
    if (typeof p === "string") setV({ offline: { ...v.offline, [field]: p } });
  };
  return (
    <Modal title="语音来源设置" onClose={onClose} wide>
      <div className="seg">
        <button className={v.source === "internal" ? "on" : ""} onClick={() => setV({ source: "internal" })}>
          内部语音转化
        </button>
        <button className={v.source === "ime" ? "on" : ""} onClick={() => setV({ source: "ime" })}>
          免费输入法
        </button>
      </div>

      {v.source === "ime" ? (
        <div className="group">
          <p className="hint">
            用微信输入法或豆包输入法说话得到文字，选中这段文字后按快捷键（或键盘上的 Record 键），本软件整理后替换原文。整理失败或未登录时保留原文。
          </p>
          <div className="row">
            <span className="label">输入法</span>
            <select value={v.ime.app} onChange={(e) => setV({ ime: { ...v.ime, app: e.target.value as "wechat" | "doubao" } })}>
              <option value="wechat">微信输入法</option>
              <option value="doubao">豆包输入法</option>
            </select>
          </div>
          <div className="row">
            <span className="label">整理快捷键</span>
            <input
              value={v.ime.hotkey}
              disabled={!permOk("inputMonitoring")}
              onChange={(e) => setV({ ime: { ...v.ime, hotkey: e.target.value } })}
              placeholder="CommandOrControl+Alt+J"
            />
            {!permOk("inputMonitoring") && <span className="bad">{permWhy("inputMonitoring")}，快捷键不可用</span>}
          </div>
          <p className="hint">格式如 CommandOrControl+Alt+J、Ctrl+Shift+Space。CommandOrControl 在 Windows 上是 Ctrl，macOS 上是 ⌘。</p>
        </div>
      ) : (
        <fieldset className="group" disabled={!internalOk}>
          {!internalOk && <div className="banner bad">{!permOk("microphone") ? permWhy("microphone") : permWhy("speechRecognition")}：内部语音转化暂不可用。</div>}
          <p className="hint">基于开源项目 SpeakMore 实现（github.com/zephyr4123/speakmore）。由本软件直接录音并转成文字，填入你自己的模型密钥即可使用。</p>
          <div className="seg">
            <button className={v.method === "native" ? "on" : ""} onClick={() => setV({ method: "native" })}>
              直出
            </button>
            <button className={v.method === "hybrid" ? "on" : ""} onClick={() => setV({ method: "hybrid" })}>
              转写后整理
            </button>
            <button className={v.method === "offline" ? "on" : ""} onClick={() => setV({ method: "offline" })}>
              本机离线
            </button>
          </div>
          {v.method === "native" && (
            <>
              <p className="hint">录音直接发给能收音频的模型，一步出成品文字。需要该服务的密钥。直出失败时，若也配置了转写服务，会写入原始转写。</p>
              <div className="row">
                <span className="label">服务</span>
                <select
                  value={NATIVE_PRESETS.find((p) => p.baseUrl === v.native.baseUrl)?.name ?? ""}
                  onChange={(e) => {
                    const p = NATIVE_PRESETS.find((x) => x.name === e.target.value);
                    if (p) setV({ native: { provider: p.provider, baseUrl: p.baseUrl, model: p.model } });
                  }}
                >
                  <option value="">自定义</option>
                  {NATIVE_PRESETS.map((p) => (
                    <option key={p.name}>{p.name}</option>
                  ))}
                </select>
                <select value={v.native.provider} onChange={(e) => setV({ native: { ...v.native, provider: e.target.value as "gemini" | "openaiAudio" } })}>
                  <option value="gemini">Gemini 接口</option>
                  <option value="openaiAudio">OpenAI 兼容音频接口</option>
                </select>
              </div>
              <div className="row">
                <span className="label">接口地址</span>
                <input className="grow" value={v.native.baseUrl} onChange={(e) => setV({ native: { ...v.native, baseUrl: e.target.value } })} />
              </div>
              <div className="row">
                <span className="label">模型</span>
                <input className="grow" value={v.native.model} onChange={(e) => setV({ native: { ...v.native, model: e.target.value } })} />
              </div>
              <KeyField slot="native" has={!!voice?.keys.native} onSaved={refreshVoice} />
            </>
          )}
          {(v.method === "hybrid" || v.method === "native") && (
            <>
              {v.method === "native" && <h3>转写服务（可选，直出失败时使用）</h3>}
              {v.method === "hybrid" && <p className="hint">录音先发给转写服务（OpenAI 兼容的 /audio/transcriptions）得到原文，再交给「云整理」的文字模型整理。</p>}
              <div className="row">
                <span className="label">转写服务</span>
                <select
                  value={ASR_PRESETS.find((p) => p.baseUrl === v.asr.baseUrl && p.model === v.asr.model)?.name ?? ""}
                  onChange={(e) => {
                    const p = ASR_PRESETS.find((x) => x.name === e.target.value);
                    if (p) setV({ asr: { ...v.asr, baseUrl: p.baseUrl, model: p.model } });
                  }}
                >
                  <option value="">自定义</option>
                  {ASR_PRESETS.map((p) => (
                    <option key={p.name}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div className="row">
                <span className="label">接口地址</span>
                <input className="grow" value={v.asr.baseUrl} onChange={(e) => setV({ asr: { ...v.asr, baseUrl: e.target.value } })} />
              </div>
              <div className="row">
                <span className="label">模型</span>
                <input value={v.asr.model} onChange={(e) => setV({ asr: { ...v.asr, model: e.target.value } })} />
                <span className="label">语言</span>
                <input className="narrow" value={v.asr.language} onChange={(e) => setV({ asr: { ...v.asr, language: e.target.value } })} placeholder="zh" />
              </div>
              <KeyField slot="asr" has={!!voice?.keys.asr} onSaved={refreshVoice} />
            </>
          )}
          {v.method === "offline" && (
            <>
              <p className="hint">用本机的 whisper.cpp 转写，录音不离开电脑。需要自己下载 whisper-cli 程序和 ggml 模型文件。开着云整理时，转写结果会再交给云整理。</p>
              <div className="row">
                <span className="label">程序</span>
                <input className="grow" value={v.offline.exePath} placeholder="whisper-cli 的路径" onChange={(e) => setV({ offline: { ...v.offline, exePath: e.target.value } })} />
                <button onClick={() => pick("exePath")}>浏览…</button>
              </div>
              <div className="row">
                <span className="label">模型</span>
                <input className="grow" value={v.offline.modelPath} placeholder="ggml-*.bin" onChange={(e) => setV({ offline: { ...v.offline, modelPath: e.target.value } })} />
                <button onClick={() => pick("modelPath")}>浏览…</button>
              </div>
              <div className="row">
                <span className="label">语言</span>
                <input className="narrow" value={v.offline.language} onChange={(e) => setV({ offline: { ...v.offline, language: e.target.value } })} />
              </div>
            </>
          )}
          <h3>Record 键</h3>
          <div className="row">
            <span className="label">按住判定</span>
            <input type="number" min={150} max={2000} step={50} value={v.holdMs} onChange={(e) => setV({ holdMs: Number(e.target.value) })} />
            <span className="muted">毫秒以上算「按住说话」，更短算「按一下开始、再按一下结束」</span>
          </div>
          <div className="row">
            <span className="label">最长录音</span>
            <input type="number" min={10} max={600} value={v.maxSecs} onChange={(e) => setV({ maxSecs: Number(e.target.value) })} />
            <span className="muted">秒</span>
          </div>
        </fieldset>
      )}
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onClose}>取消</button>
        <button
          className="primary"
          onClick={async () => {
            await saveSettings(s);
            onClose();
          }}
        >
          保存
        </button>
      </div>
    </Modal>
  );
}

export function ImportModal({ path, preview, onClose }: { path: string; preview: Imported; onClose: () => void }) {
  const { reloadConfig, toast, refreshVoice, setSettingsLocal } = useApp();
  return (
    <Modal title="导入配置" onClose={onClose}>
      <p>
        {preview.legacy ? `这是旧版 v${preview.sourceVersion} 的 .ckf 文件，已转换成当前格式。` : `CtrlVibe v${preview.sourceVersion} 配置文件。`}
        包含 {preview.config.modes.length} 个模式：{preview.config.modes.map((m) => m.name).join("、")}。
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
          <p>这个文件里有会启动程序或打开网址的按键，确认来源可信再导入：</p>
          <ul className="mono small">
            {preview.external.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="hint">导入会替换当前的草稿配置，点「同步到键盘」后生效。</p>
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onClose}>取消</button>
        <button
          className="primary"
          onClick={async () => {
            try {
              const n = await api.importApply(path);
              await reloadConfig();
              setSettingsLocal(await api.settings());
              refreshVoice();
              toast("ok", `已导入，${n} 项改动待同步`);
              onClose();
            } catch (e) {
              toast("error", errText(e));
            }
          }}
        >
          导入
        </button>
      </div>
    </Modal>
  );
}

export function QuitModal({ onClose }: { onClose: () => void }) {
  const { view, toast } = useApp();
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="退出 CtrlVibe" onClose={onClose}>
      <p>
        还有 <b>{view?.unsynced}</b> 项改动没有同步到键盘。退出后草稿会保留在本地，下次打开还在。
      </p>
      <p className="hint">退出后键盘的按键、旋钮和语音键都不再工作；只想关窗口的话，点窗口的关闭按钮即可缩到托盘。</p>
      <div className="row gap-top">
        <span className="spacer" />
        <button onClick={onClose}>取消</button>
        <button onClick={() => api.quit()}>不同步，直接退出</button>
        <button
          className="primary"
          disabled={!view?.link || busy}
          title={view?.link ? "" : "键盘未连接"}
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
          同步后退出
        </button>
      </div>
    </Modal>
  );
}

export function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="帮助" onClose={onClose} wide>
      <div className="help">
        <h3>日常使用</h3>
        <ul>
          <li>插上 USB 线自动识别；拔线后自动切到蓝牙；断线后自动重连。</li>
          <li>关掉窗口只是缩到托盘（macOS 是菜单栏图标），键盘照常可用。托盘菜单里可以设置开机自启。</li>
          <li>旋钮：转动切换 AI 工具；按下进入当前工具，转动切换模型；再按一下退出。</li>
          <li>拨杆三档对应三种权限档位，每档有自己的灯色和一组动作。</li>
          <li>Record 键：按一下开始说话、再按一下结束；也可以按住说话、松手结束。整理后的文字用粘贴方式写到光标处。</li>
        </ul>
        <h3>修改配置</h3>
        <ul>
          <li>点「编辑配置」后界面临时接管键盘：按键盘上的键会在界面上选中对应部件，不执行动作；退出编辑后归还。</li>
          <li>改动先存在本地草稿，底部显示未同步条数；点「同步到键盘」才生效并写入设备。</li>
          <li>「导出」生成 .ckf 文件（不含密钥），「导入」支持当前格式和旧版 .ckf。</li>
        </ul>
        <h3>灯效</h3>
        <p>六种状态：空闲、处理中、完成、错误、录音中、低电。在灯条配置里设置颜色和效果。</p>
        <h3>没有硬件时</h3>
        <p>运行「CtrlVibe K9 模拟器」，它模拟键盘的 USB 和蓝牙两条链路，驱动会像连接真键盘一样连上它。</p>
      </div>
    </Modal>
  );
}
