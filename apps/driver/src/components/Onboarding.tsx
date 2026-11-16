import { useState } from "react";
import { api, errText, type PermId } from "../api";
import { useApp } from "../state";
import { ScreenInfo } from "./Widgets";
import { tr } from "../i18n";

const STEPS = [tr("欢迎", "Welcome"), tr("系统授权", "System access"), tr("语音授权", "Voice access"), tr("开始体验", "Try it")];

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
              <span className="muted small">{tr("用于", "Used for ")}{p.affects}</span>
              <span className="spacer" />
              <span className="perm-status">{p.status === "notRequired" ? tr("无需授权", "Not needed") : ok ? tr("已授权", "Allowed") : p.status === "unknown" ? tr("未知", "Unknown") : tr("未授权", "Not allowed")}</span>
              {p.canOpen && !ok && (
                <button className="mini" onClick={() => api.openPermission(p.id).catch((e) => toast("error", errText(e)))}>
                  {tr("去开启", "Open")}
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
      return tr(`K${(ev.id as number) + 1} ${ev.down ? "按下" : "松开"}`, `K${(ev.id as number) + 1} ${ev.down ? "pressed" : "released"}`);
    case "record":
      return tr(`Record ${ev.down ? "按下" : "松开"}`, `Record ${ev.down ? "pressed" : "released"}`);
    case "knob":
      return tr(`旋钮${(ev.delta as number) > 0 ? "顺时针" : "逆时针"}转动`, `Knob turned ${(ev.delta as number) > 0 ? "clockwise" : "counter-clockwise"}`);
    case "knobPress":
      return tr(`旋钮${ev.down ? "按下" : "松开"}`, `Knob ${ev.down ? "pressed" : "released"}`);
    case "switch":
      return tr(`拨杆拨到第 ${(ev.pos as number) + 1} 档`, `Switch moved to position ${(ev.pos as number) + 1}`);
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
              <h1>{tr("欢迎使用 CtrlVibe", "Welcome to CtrlVibe")}</h1>
              <p>{tr("CtrlVibe K9 是给 AI 编程工具用的小键盘：八个可编程按键、旋钮、三档拨杆、灯条、1.14 英寸彩屏，以及一个 Record 语音键。", "CtrlVibe K9 is a macro pad for AI coding tools: eight programmable keys, a knob, a three-position switch, a light bar, a 1.14\" color screen and a Record voice key.")}</p>
              <p>{tr("接下来两步检查系统权限，然后试一下键盘。", "The next two steps check system permissions, then you can try the keyboard.")}</p>
              <div className={`status-card ${view?.link ? "ok" : "bad"}`}>
                <p>
                  <i className="led" />
                  {view?.link ? tr(`已通过${view.link === "usb" ? " USB " : "蓝牙"}连上 ${view.device?.model ?? "键盘"}`, `Connected to ${view.device?.model ?? "the keyboard"} via ${view.link === "usb" ? "USB" : "Bluetooth"}`) : tr("还没有连上键盘：插上 USB 线，或打开键盘蓝牙", "Keyboard not connected yet: plug in USB or turn on its Bluetooth")}
                </p>
              </div>
            </>
          )}
          {step === 1 && (
            <>
              <h1>{tr("系统授权", "System access")}</h1>
              {platform === "macos" ? (
                <p>{tr("macOS 需要「辅助功能」和「输入监控」两项授权，按键映射和文字写入才能工作。点「去开启」打开系统设置，勾选 CtrlVibe 后回到这里，状态会自动刷新。", "macOS needs Accessibility and Input Monitoring access for key mapping and typing. Click \"Open\", enable CtrlVibe in System Settings, and come back; the status refreshes automatically.")}</p>
              ) : (
                <p>{tr("Windows 上这几项一般无需授权，直接下一步即可。", "Windows usually needs none of these; just continue.")}</p>
              )}
              <PermRows ids={["accessibility", "inputMonitoring", "bluetooth"]} />
            </>
          )}
          {step === 2 && (
            <>
              <h1>{tr("语音授权", "Voice access")}</h1>
              <p>{tr("Record 键录音需要麦克风权限。也可以先选「免费输入法」，用微信或豆包输入法说话，再由 CtrlVibe 整理。", "Recording with the Record key needs microphone access. You can also pick \"Free input method\": dictate with WeChat or Doubao IME and let CtrlVibe polish it.")}</p>
              <PermRows ids={["microphone", "speechRecognition"]} />
              {settings && (
                <div className="seg">
                  <button
                    className={settings.voice.source === "internal" ? "on" : ""}
                    onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "internal" } })}
                  >
                    {tr("内部语音转化", "Built-in speech")}
                  </button>
                  <button
                    className={settings.voice.source === "ime" ? "on" : ""}
                    onClick={() => saveSettings({ ...settings, voice: { ...settings.voice, source: "ime" } })}
                  >
                    {tr("免费输入法", "Free input method")}
                  </button>
                </div>
              )}
              <p className="hint">{tr("模型密钥稍后在右侧「语音来源 → 设置」里填。", "Add model keys later under Voice source → Settings on the right.")}</p>
            </>
          )}
          {step === 3 && (
            <>
              <h1>{tr("开始体验", "Try it")}</h1>
              <p>{tr("按一下键盘上的任意键、转一下旋钮或拨一下拨杆，这里会显示收到的操作。屏幕内容全部由电脑下发。", "Press any key, turn the knob or move the switch; the input shows up here. Everything on the keyboard screen comes from the computer.")}</p>
              <div className="try">
                <ScreenInfo frame={view?.link ? frame : null} />
                <div className="try-log">
                  {lastInput ? (
                    <p className="good big">{tr("收到：", "Received: ")}{describeInput(lastInput.ev as { t: string })}</p>
                  ) : (
                    <p className="muted">{tr("等待键盘操作…", "Waiting for keyboard input…")}</p>
                  )}
                  {!view?.link && <p className="bad">{tr("键盘未连接", "Keyboard not connected")}</p>}
                </div>
              </div>
            </>
          )}
        </div>
        <footer className="onboard-foot">
          <button className="link" onClick={finish}>
            {tr("跳过", "Skip")}
          </button>
          <span className="spacer" />
          <button disabled={step === 0} onClick={() => setStep(step - 1)}>
            {tr("上一步", "Back")}
          </button>
          <button className="primary" onClick={() => (last ? finish() : setStep(step + 1))}>
            {last ? tr("完成", "Done") : tr("下一步", "Next")}
          </button>
        </footer>
      </div>
    </div>
  );
}
