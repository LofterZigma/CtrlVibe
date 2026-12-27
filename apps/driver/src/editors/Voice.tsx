// 录音（Record 键）相关的全部设置：语音来源、识别方式与密钥、Record 键手感、云整理账号。
// 从「设置」页和原右侧检查面板里剥离出来，单独占左侧一个按钮。
import { useState } from "react";
import { describeAction } from "../api";
import type { ModalName } from "../components/Chrome";
import { VoiceForm } from "../components/Modals";
import { tr } from "../i18n";
import { useApp } from "../state";

export function VoicePage({ openModal }: { openModal: (m: ModalName) => void }) {
  const { settings, saveSettings, voice, view } = useApp();
  const [editing, setEditing] = useState(false);
  if (!settings) return null;
  const recording = view?.voicePhase === "recording";
  const polishOn = !!voice?.keys.polish;

  return (
    <div className="editor voice-page">
      <h2>
        {tr("录音", "Recording")}
        <small>· Record</small>
        {recording && <span className="badge live">{tr("录音中", "Recording")}</span>}
      </h2>

      {/* 当前状态 */}
      <div className={`status-card big ${voice?.ready ? "ok" : "bad"}`}>
        <p>
          <i className="led" />
          <b>{voice?.ready ? tr("语音输入可用", "Voice input ready") : tr("语音输入暂不可用", "Voice input not ready")}</b>
        </p>
        <p className="small muted">{voice?.summary}</p>
        {voice?.problems.map((p) => (
          <p key={p} className="small bad">
            · {p}
          </p>
        ))}
        {view?.voiceMessage && view.voiceStatus !== "idle" && <p className="small">{view.voiceMessage}</p>}
      </div>

      {/* 语音来源：改了立即生效 */}
      <section className="block">
        <h3>{tr("语音来源", "Voice source")}</h3>
        <div className="choice">
          <button
            className={settings.voice.source === "internal" ? "on" : ""}
            onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "internal" } })}
          >
            <b>{tr("内部语音转化", "Built-in speech")}</b>
            <span>{tr("按 Record 由本软件录音并转成文字", "Press Record; CtrlVibe records and transcribes")}</span>
          </button>
          <button
            className={settings.voice.source === "ime" ? "on" : ""}
            onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "ime" } })}
          >
            <b>{tr("免费输入法", "Free input method")}</b>
            <span>{tr("用微信 / 豆包输入法说出文字，选中后按 Record 整理", "Dictate with WeChat / Doubao IME, select, press Record to polish")}</span>
          </button>
        </div>
        <p className="hint">
          {tr("Record 键：按一下开始、再按一下结束；或按住说话、松手结束（按住超过", "Record key: press to start and again to stop, or hold to talk and release (holding longer than ")} {settings.voice.holdMs}
          {tr("ms 算按住）。整理后的文字用粘贴方式写到光标处。", " ms counts as hold). The polished text is pasted at the cursor.")}
        </p>
      </section>

      {/* 识别方式、密钥、Record 键手感 */}
      <section className="block">
        <h3>
          {settings.voice.source === "ime" ? tr("输入法与快捷键", "IME and shortcut") : tr("识别方式与密钥", "Recognition and keys")}
          <span className="spacer" />
          {!editing && (
            <button className="mini" onClick={() => setEditing(true)}>
              {tr("修改", "Edit")}
            </button>
          )}
        </h3>
        {editing ? (
          <VoiceForm onDone={() => setEditing(false)} />
        ) : (
          <VoiceSummary />
        )}
      </section>

      {/* 云整理 */}
      <section className="block">
        <h3>{tr("云整理", "Cloud polish")}</h3>
        <label className="switch-row">
          <input
            type="checkbox"
            checked={settings.polish.enabled}
            onChange={(e) => saveSettings({ ...settings, polish: { ...settings.polish, enabled: e.target.checked } })}
          />
          <span>{tr("删语气词、改口只留最后一次、并列内容成条、补标点分段", "Remove fillers, keep only the last correction, turn lists into items, add punctuation and paragraphs")}</span>
        </label>
        <div className={`status-card ${polishOn ? "ok" : "bad"}`}>
          <p>
            <i className="led" />
            {polishOn ? tr(`已登录 · ${settings.polish.vendor}`, `Signed in · ${settings.polish.vendor}`) : tr("未登录", "Not signed in")}
            <span className="spacer" />
            <button className="mini" onClick={() => openModal("account")}>
              {polishOn ? tr("管理账号", "Manage account") : tr("登录", "Sign in")}
            </button>
          </p>
          <p className="small muted">
            {polishOn
              ? `${settings.polish.model}${settings.polish.verifiedAt ? tr(` · 验证于 ${settings.polish.verifiedAt}`, ` · verified ${settings.polish.verifiedAt}`) : ""}`
              : tr("未登录或整理失败时，写入原始转写文字", "When not signed in or polishing fails, the raw transcript is typed")}
          </p>
        </div>
      </section>
    </div>
  );
}

/** 不在修改状态时，把当前识别设置列出来 */
function VoiceSummary() {
  const { settings, voice } = useApp();
  if (!settings) return null;
  const v = settings.voice;
  const rows: [string, string][] =
    v.source === "ime"
      ? [
          [tr("输入法", "Input method"), v.ime.app === "wechat" ? tr("微信输入法", "WeChat IME") : tr("豆包输入法", "Doubao IME")],
          [tr("输入法语音键", "IME voice key"), describeAction(v.ime.action)],
          [tr("按 Record 时", "On Record"), v.ime.hold ? tr("保持按住，再按一次松开", "Hold down; press again to release") : tr("执行一次", "Press once")],
        ]
      : [
          [tr("方式", "Method"), { native: tr("直出", "Direct"), hybrid: tr("转写后整理", "Transcribe + polish"), offline: tr("本机离线", "On-device"), apple: tr("苹果语音识别", "Apple speech") }[v.method]],
          ...(v.method === "native"
            ? ([[tr("音频模型", "Audio model"), `${v.native.model} · ${voice?.keys.native ? tr("已填密钥", "key saved") : tr("未填密钥", "no key")}`]] as [string, string][])
            : []),
          ...(v.method === "apple"
            ? ([[tr("识别引擎", "Engine"), tr("macOS 自带语音识别（本机）", "macOS built-in speech (on device)")], [tr("语言", "Language"), v.offline.language || tr("系统首选语言", "System language")]] as [string, string][])
            : v.method !== "offline"
            ? ([[tr("转写服务", "Transcription"), `${v.asr.model} · ${voice?.keys.asr ? tr("已填密钥", "key saved") : tr("未填密钥", "no key")}`]] as [string, string][])
            : ([[tr("转写引擎", "Engine"), tr("内置 whisper.cpp", "Built-in whisper.cpp")], [tr("模型文件", "Model file"), v.offline.modelPath || tr("自动（下载好的模型）", "Auto (downloaded model)")]] as [string, string][])),
          [tr("按住判定", "Hold threshold"), `${v.holdMs} ms`],
          [tr("最长录音", "Max recording"), `${v.maxSecs} s`],
          ...([[tr("自动发送", "Auto-send"), v.autoSend ? tr("开启（回车发送）", "On (press Enter)") : tr("关闭", "Off")]] as [string, string][]),
        ];
  return (
    <dl className="kv soft">
      {rows.map(([k, val]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={val.includes(tr("未填", "no key")) || val === tr("未设置", "Not set") ? "warn" : ""}>{val}</dd>
        </div>
      ))}
    </dl>
  );
}
