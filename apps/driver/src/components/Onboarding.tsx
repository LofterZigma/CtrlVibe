import { useState } from "react";
import { api, errText, type PermId } from "../api";
import { useApp } from "../state";
import { LcdPreview } from "./Device";

const STEPS = ["欢迎", "系统授权", "语音授权", "开始体验"];

function PermRows({ ids }: { ids: PermId[] }) {
  const { perms, toast } = useApp();
  const list = perms.filter((p) => ids.includes(p.id));
  return (
    <ul className="perms big">
      {list.map((p) => {
        const ok = p.status === "granted" || p.status === "notRequired";
        return (
          <li key={p.id}>
            <div className={`perm ${p.status}`}>
              <i />
              <span className="perm-name">{p.name}</span>
              <span className="muted small">用于{p.affects}</span>
              <span className="spacer" />
              <span className="perm-status">{p.status === "notRequired" ? "无需授权" : ok ? "已授权" : p.status === "unknown" ? "未知" : "未授权"}</span>
              {p.canOpen && !ok && (
                <button className="mini" onClick={() => api.openPermission(p.id).catch((e) => toast("error", errText(e)))}>
                  去开启
                </button>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function describeInput(ev: { t: string; [k: string]: unknown }): string {
  switch (ev.t) {
    case "key":
      return `K${(ev.id as number) + 1} ${ev.down ? "按下" : "松开"}`;
    case "record":
      return `Record ${ev.down ? "按下" : "松开"}`;
    case "knob":
      return `旋钮${(ev.delta as number) > 0 ? "顺时针" : "逆时针"}转动`;
    case "knobPress":
      return `旋钮${ev.down ? "按下" : "松开"}`;
    case "switch":
      return `拨杆拨到第 ${(ev.pos as number) + 1} 档`;
    default:
      return ev.t;
  }
}

export function Onboarding({ onDone }: { onDone: () => void }) {
  const { platform, view, frame, lastInput, settings, saveSettings } = useApp();
  const [step, setStep] = useState(0);
  const last = step === STEPS.length - 1;
  const finish = async () => {
    await api.finishOnboarding();
    onDone();
  };
  return (
    <div className="onboard-bg">
      <div className="onboard">
        <ol className="steps">
          {STEPS.map((s, i) => (
            <li key={s} className={i === step ? "on" : i < step ? "done" : ""}>
              <span>{i < step ? "✓" : i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
        <div className="onboard-body">
          {step === 0 && (
            <>
              <h1>欢迎使用 CtrlVibe</h1>
              <p>CtrlVibe K9 是给 AI 编程工具用的小键盘：九个可编程按键、旋钮、三档拨杆、灯条、1.14 英寸彩屏，以及一个 Record 语音键。</p>
              <p>接下来两步检查系统权限，然后试一下键盘。</p>
              <div className={`status-card ${view?.link ? "ok" : "bad"}`}>
                <p>
                  <i className="led" />
                  {view?.link ? `已通过${view.link === "usb" ? " USB " : "蓝牙"}连上 ${view.device?.model ?? "键盘"}` : "还没有连上键盘：插上 USB 线，或打开键盘蓝牙"}
                </p>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <h1>系统授权</h1>
              {platform === "macos" ? (
                <p>macOS 需要「辅助功能」和「输入监控」两项授权，按键映射和文字写入才能工作。点「去开启」打开系统设置，勾选 CtrlVibe 后回到这里，状态会自动刷新。</p>
              ) : (
                <p>Windows 上这几项一般无需授权，直接下一步即可。</p>
              )}
              <PermRows ids={["accessibility", "inputMonitoring", "bluetooth"]} />
            </>
          )}
          {step === 2 && (
            <>
              <h1>语音授权</h1>
              <p>Record 键录音需要麦克风权限。也可以先选「免费输入法」，用微信或豆包输入法说话，再由 CtrlVibe 整理。</p>
              <PermRows ids={["microphone", "speechRecognition"]} />
              {settings && (
                <div className="seg">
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
              <p className="hint">模型密钥稍后在右侧「语音来源 → 设置」里填。</p>
            </>
          )}
          {step === 3 && (
            <>
              <h1>开始体验</h1>
              <p>按一下键盘上的任意键、转一下旋钮或拨一下拨杆，这里会显示收到的操作。屏幕内容全部由电脑下发。</p>
              <div className="try">
                <LcdPreview frame={frame} scale={1.4} />
                <div className="try-log">
                  {lastInput ? (
                    <p className="good big">收到：{describeInput(lastInput.ev as { t: string })}</p>
                  ) : (
                    <p className="muted">等待键盘操作…</p>
                  )}
                  {!view?.link && <p className="bad">键盘未连接</p>}
                </div>
              </div>
            </>
          )}
        </div>
        <footer className="onboard-foot">
          <button className="link" onClick={finish}>
            跳过
          </button>
          <span className="spacer" />
          <button disabled={step === 0} onClick={() => setStep(step - 1)}>
            上一步
          </button>
          <button className="primary" onClick={() => (last ? finish() : setStep(step + 1))}>
            {last ? "完成" : "下一步"}
          </button>
        </footer>
      </div>
    </div>
  );
}
