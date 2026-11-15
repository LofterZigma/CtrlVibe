import { open } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import {
  ACTION_TYPE_LABEL,
  api,
  comboText,
  errText,
  MOD_LABEL,
  onMac,
  type Action,
  type ActionType,
  type MacroStep,
  type Mod,
  keyFromEvent,
} from "../api";
import { useApp } from "../state";

const MODS: Mod[] = ["mod", "ctrl", "shift", "alt", "meta"];

function blank(type: ActionType): Action {
  switch (type) {
    case "none":
      return { type: "none" };
    case "key":
      return { type: "key", key: "enter" };
    case "combo":
      return { type: "combo", mods: ["mod"], key: "c" };
    case "macro":
      return { type: "macro", steps: [{ type: "text", text: "" }] };
    case "launchApp":
      return { type: "launchApp", path: "", args: [] };
    case "openUrl":
      return { type: "openUrl", url: "https://" };
  }
}

/** 点一下后按下想要的键（可带修饰键） */
export function KeyCapture({
  mods,
  keyValue,
  allowMods,
  onChange,
  disabled,
}: {
  mods: Mod[];
  keyValue: string;
  allowMods: boolean;
  onChange: (mods: Mod[], key: string) => void;
  disabled?: boolean;
}) {
  const [listening, setListening] = useState(false);
  return (
    <button
      type="button"
      className={`capture ${listening ? "listening" : ""}`}
      disabled={disabled}
      onClick={() => setListening(true)}
      onBlur={() => setListening(false)}
      onKeyDown={(e) => {
        if (!listening) return;
        e.preventDefault();
        e.stopPropagation();
        const key = keyFromEvent(e);
        if (!key) return;
        const m: Mod[] = [];
        if (allowMods) {
          if (onMac() ? e.metaKey : e.ctrlKey) m.push("mod");
          if (onMac() && e.ctrlKey) m.push("ctrl");
          if (!onMac() && e.metaKey) m.push("meta");
          if (e.shiftKey) m.push("shift");
          if (e.altKey) m.push("alt");
        }
        onChange(m, key);
        setListening(false);
      }}
    >
      {listening ? "按下按键…" : comboText(allowMods ? mods : [], keyValue)}
    </button>
  );
}

function ModPicker({ mods, onChange }: { mods: Mod[]; onChange: (m: Mod[]) => void }) {
  return (
    <div className="mods">
      {MODS.map((m) => (
        <label key={m} className={`mod ${mods.includes(m) ? "on" : ""}`} title={m === "mod" ? "Windows 上是 Ctrl，macOS 上是 ⌘" : undefined}>
          <input
            type="checkbox"
            checked={mods.includes(m)}
            onChange={(e) => onChange(e.target.checked ? [...mods, m] : mods.filter((x) => x !== m))}
          />
          {m === "mod" ? "主键 (Ctrl/⌘)" : onMac() ? MOD_LABEL[m].mac : MOD_LABEL[m].win}
        </label>
      ))}
    </div>
  );
}

function MacroEditor({ steps, onChange }: { steps: MacroStep[]; onChange: (s: MacroStep[]) => void }) {
  const set = (i: number, s: MacroStep) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= steps.length) return;
    const n = [...steps];
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <div className="macro">
      {steps.map((s, i) => (
        <div className="macro-step" key={i}>
          <span className="step-no">{i + 1}</span>
          <select
            value={s.type}
            onChange={(e) => {
              const t = e.target.value as MacroStep["type"];
              set(i, t === "key" ? { type: "key", mods: [], key: "enter" } : t === "text" ? { type: "text", text: "" } : { type: "delay", ms: 100 });
            }}
          >
            <option value="key">按键</option>
            <option value="text">输入文字</option>
            <option value="delay">等待</option>
          </select>
          {s.type === "key" && (
            <KeyCapture mods={s.mods} keyValue={s.key} allowMods onChange={(mods, key) => set(i, { type: "key", mods, key })} />
          )}
          {s.type === "text" && (
            <input className="grow" value={s.text} placeholder="例如 /clear" onChange={(e) => set(i, { type: "text", text: e.target.value })} />
          )}
          {s.type === "delay" && (
            <>
              <input
                type="number"
                min={10}
                max={10000}
                step={10}
                value={s.ms}
                onChange={(e) => set(i, { type: "delay", ms: Math.max(10, Math.min(10000, Number(e.target.value) || 0)) })}
              />
              <span className="muted">毫秒</span>
            </>
          )}
          <span className="spacer" />
          <button className="icon" onClick={() => move(i, -1)} title="上移">↑</button>
          <button className="icon" onClick={() => move(i, 1)} title="下移">↓</button>
          <button className="icon" onClick={() => onChange(steps.filter((_, j) => j !== i))} title="删除">✕</button>
        </div>
      ))}
      <div className="row">
        <button onClick={() => onChange([...steps, { type: "key", mods: [], key: "enter" }])}>+ 按键</button>
        <button onClick={() => onChange([...steps, { type: "text", text: "" }])}>+ 文字</button>
        <button onClick={() => onChange([...steps, { type: "delay", ms: 100 }])}>+ 等待</button>
      </div>
      <p className="hint">文字步骤用粘贴写入，中文输入法开着也不会乱序。</p>
    </div>
  );
}

export function ActionEditor({
  value,
  onChange,
  disabled,
  allowNone = true,
}: {
  value: Action;
  onChange: (a: Action) => void;
  disabled?: boolean;
  allowNone?: boolean;
}) {
  const { permOk, toast } = useApp();
  const [testing, setTesting] = useState(0);
  const types: ActionType[] = allowNone ? ["none", "key", "combo", "macro", "launchApp", "openUrl"] : ["key", "combo", "macro", "launchApp", "openUrl"];

  const test = async () => {
    setTesting(3);
    const t = setInterval(() => setTesting((n) => Math.max(0, n - 1)), 1000);
    try {
      await api.testAction(value, 3000);
      toast("ok", "已执行");
    } catch (e) {
      toast("error", errText(e));
    } finally {
      clearInterval(t);
      setTesting(0);
    }
  };

  return (
    <fieldset className="action" disabled={disabled}>
      <div className="seg">
        {types.map((t) => (
          <button key={t} className={value.type === t ? "on" : ""} onClick={() => value.type !== t && onChange(blank(t))}>
            {ACTION_TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      {value.type === "key" && (
        <div className="row">
          <span className="label">按键</span>
          <KeyCapture mods={[]} keyValue={value.key} allowMods={false} onChange={(_, key) => onChange({ type: "key", key })} />
          <span className="hint">点一下，再按想要的键</span>
        </div>
      )}
      {value.type === "combo" && (
        <>
          <div className="row">
            <span className="label">组合</span>
            <KeyCapture mods={value.mods} keyValue={value.key} allowMods onChange={(mods, key) => onChange({ type: "combo", mods: mods.length ? mods : value.mods, key })} />
          </div>
          <ModPicker mods={value.mods} onChange={(mods) => onChange({ ...value, mods })} />
        </>
      )}
      {value.type === "macro" && <MacroEditor steps={value.steps} onChange={(steps) => onChange({ type: "macro", steps })} />}
      {value.type === "launchApp" && (
        <>
          <div className="row">
            <span className="label">应用</span>
            <input className="grow" value={value.path} placeholder={onMac() ? "Terminal 或 /Applications/Cursor.app" : "C:\\Program Files\\…\\app.exe 或快捷方式"} onChange={(e) => onChange({ ...value, path: e.target.value })} />
            <button
              onClick={async () => {
                const p = await open({ multiple: false, directory: false });
                if (typeof p === "string") onChange({ ...value, path: p });
              }}
            >
              浏览…
            </button>
          </div>
          <div className="row">
            <span className="label">参数</span>
            <input
              className="grow"
              value={value.args.join(" ")}
              placeholder="可选，用空格分隔"
              onChange={(e) => onChange({ ...value, args: e.target.value.split(" ").filter(Boolean) })}
            />
          </div>
        </>
      )}
      {value.type === "openUrl" && (
        <div className="row">
          <span className="label">网址</span>
          <input className="grow" value={value.url} onChange={(e) => onChange({ type: "openUrl", url: e.target.value })} />
          {!/^https?:\/\//i.test(value.url) && <span className="bad">要以 http:// 或 https:// 开头</span>}
        </div>
      )}
      {value.type !== "none" && (
        <div className="row">
          <button className="ghost" disabled={!!testing || !permOk("accessibility")} onClick={test} title={permOk("accessibility") ? "" : "辅助功能权限未开启"}>
            {testing ? `${testing} 秒后执行，请切到目标窗口…` : "试运行"}
          </button>
          <span className="hint">试运行直接用草稿里的设置，不需要先同步</span>
        </div>
      )}
    </fieldset>
  );
}
