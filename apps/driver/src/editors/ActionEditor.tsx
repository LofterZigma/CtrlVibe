import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";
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
import { tr } from "../i18n";
import { Select } from "../components/Select";

const MODS: Mod[] = ["mod", "ctrl", "shift", "alt", "meta"];

/** 单独按下的修饰键 → 配置里的键名（与后端 parse_key 对应） */
const LONE_KEY: Record<string, string> = { Control: "ctrl", Shift: "shift", Alt: "alt", Meta: "meta" };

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
  const btn = useRef<HTMLButtonElement>(null);
  // 按下期间暂存的组合；全部松开后才提交
  const pending = useRef<{ mods: Mod[]; key: string } | null>(null);
  // 当前按住的非修饰键
  const held = useRef(new Set<string>());
  // 当前按住的修饰键（按 e.code 记，不依赖事件上的修饰键标志）
  const modsDown = useRef(new Set<string>());
  // 单独按一个修饰键：按下期间没按过别的键，松开时记录；空串表示已作废
  const lone = useRef<string | null>(null);
  const stop = () => {
    pending.current = null;
    held.current.clear();
    modsDown.current.clear();
    lone.current = null;
    setListening(false);
  };
  const isModKey = (k: string) => k === "Control" || k === "Shift" || k === "Alt" || k === "Meta";
  // 左/右修饰键统一的写法（有些 WebView 里 e.key 不是 Meta/Control…，但 e.code 一定是）
  const modName = (e: KeyboardEvent) =>
    ({ MetaLeft: "Meta", MetaRight: "Meta", ControlLeft: "Control", ControlRight: "Control", ShiftLeft: "Shift", ShiftRight: "Shift", AltLeft: "Alt", AltRight: "Alt" })[e.code] ?? (isModKey(e.key) ? e.key : null);
  // macOS 的 WKWebView 里点击按钮不会让它获得键盘焦点，所以监听挂在 window 上（捕获阶段），不依赖焦点
  useEffect(() => {
    if (!listening) return;
    const onDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      modsDown.current.add(e.code);
      const mod = modName(e);
      if (mod) {
        lone.current = lone.current === null && !pending.current ? mod : "";
        return;
      }
      lone.current = "";
      const key = keyFromEvent(e);
      if (!key) return;
      held.current.add(e.code);
      const m: Mod[] = [];
      if (allowMods) {
        const md = modsDown.current;
        const has = (k: string) => md.has(k + "Left") || md.has(k + "Right");
        if (has(onMac() ? "Meta" : "Control")) m.push("mod");
        if (onMac() && has("Control")) m.push("ctrl");
        if (!onMac() && has("Meta")) m.push("meta");
        if (has("Shift")) m.push("shift");
        if (has("Alt")) m.push("alt");
      }
      pending.current = { mods: m, key };
    };
    const onUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (lone.current && modName(e) === lone.current && !pending.current && held.current.size === 0) {
        const k = LONE_KEY[lone.current];
        stop();
        if (k) onChange([], k);
        return;
      }
      held.current.delete(e.code);
      modsDown.current.delete(e.code);
      // 不依赖 e.ctrlKey/metaKey 等标志（macOS 的 WKWebView 里按 ⌘ 时这些标志偶尔仍是 false）
      const anyMod = modsDown.current.size > 0;
      if (!anyMod) lone.current = null;
      // macOS 按住 ⌘ 时字母键不会触发 keyup，所以松开修饰键也算结束
      const done = held.current.size === 0 || !!modName(e);
      if (pending.current && !anyMod && done) {
        const p = pending.current;
        stop();
        onChange(p.mods, p.key);
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (btn.current && !btn.current.contains(e.target as Node)) stop();
    };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [listening, allowMods, onChange]);
  return (
    <button
      ref={btn}
      type="button"
      className={`capture ${listening ? "listening" : ""}`}
      disabled={disabled}
      onClick={() => {
        pending.current = null;
        held.current.clear();
        modsDown.current.clear();
        lone.current = null;
        setListening(true);
      }}
    >
      {listening ? tr("按下按键或组合键，松开后记录（也可单按一个修饰键）…", "Press a key or combo, release to record (a lone modifier works too)…") : comboText(allowMods ? mods : [], keyValue)}
    </button>
  );
}

function ModPicker({ mods, onChange }: { mods: Mod[]; onChange: (m: Mod[]) => void }) {
  return (
    <div className="mods">
      {MODS.map((m) => (
        <label key={m} className={`mod ${mods.includes(m) ? "on" : ""}`} title={m === "mod" ? tr("Windows 上是 Ctrl，macOS 上是 ⌘", "Ctrl on Windows, ⌘ on macOS") : undefined}>
          <input
            type="checkbox"
            checked={mods.includes(m)}
            onChange={(e) => onChange(e.target.checked ? [...mods, m] : mods.filter((x) => x !== m))}
          />
          {m === "mod" ? tr("主键 (Ctrl/⌘)", "Primary (Ctrl/⌘)") : onMac() ? MOD_LABEL[m].mac : MOD_LABEL[m].win}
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
          <Select
            value={s.type}
            onChange={(e) => {
              const t = e.target.value as MacroStep["type"];
              set(i, t === "key" ? { type: "key", mods: [], key: "enter" } : t === "text" ? { type: "text", text: "" } : { type: "delay", ms: 100 });
            }}
          >
            <option value="key">{tr("按键", "Keys")}</option>
            <option value="text">{tr("输入文字", "Type text")}</option>
            <option value="delay">{tr("等待", "Wait")}</option>
          </Select>
          {s.type === "key" && (
            <KeyCapture mods={s.mods} keyValue={s.key} allowMods onChange={(mods, key) => set(i, { type: "key", mods, key })} />
          )}
          {s.type === "text" && (
            <input className="grow" value={s.text} placeholder={tr("例如 /clear", "e.g. /clear")} onChange={(e) => set(i, { type: "text", text: e.target.value })} />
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
              <span className="muted">{tr("毫秒", "ms")}</span>
            </>
          )}
          <span className="spacer" />
          <button className="icon" onClick={() => move(i, -1)} title={tr("上移", "Move up")}>↑</button>
          <button className="icon" onClick={() => move(i, 1)} title={tr("下移", "Move down")}>↓</button>
          <button className="icon" onClick={() => onChange(steps.filter((_, j) => j !== i))} title={tr("删除", "Delete")}>✕</button>
        </div>
      ))}
      <div className="row">
        <button onClick={() => onChange([...steps, { type: "key", mods: [], key: "enter" }])}>{tr("+ 按键", "+ Key")}</button>
        <button onClick={() => onChange([...steps, { type: "text", text: "" }])}>{tr("+ 文字", "+ Text")}</button>
        <button onClick={() => onChange([...steps, { type: "delay", ms: 100 }])}>{tr("+ 等待", "+ Wait")}</button>
      </div>
      <p className="hint">{tr("文字步骤用粘贴写入，中文输入法开着也不会乱序。", "Text steps are pasted, so an active Chinese IME won't scramble them.")}</p>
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
      toast("ok", tr("已执行", "Done"));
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
          <span className="label">{tr("按键", "Keys")}</span>
          <KeyCapture mods={[]} keyValue={value.key} allowMods={false} onChange={(_, key) => onChange({ type: "key", key })} />
          <span className="hint">{tr("点一下，再按想要的键", "Click, then press the key you want")}</span>
        </div>
      )}
      {value.type === "combo" && (
        <>
          <div className="row">
            <span className="label">{tr("组合", "Shortcut")}</span>
            <KeyCapture mods={value.mods} keyValue={value.key} allowMods onChange={(mods, key) => onChange(!mods.length && ["ctrl", "shift", "alt", "meta"].includes(key) ? { type: "key", key } : { type: "combo", mods: mods.length ? mods : value.mods, key })} />
          </div>
          <ModPicker mods={value.mods} onChange={(mods) => onChange({ ...value, mods })} />
        </>
      )}
      {value.type === "macro" && <MacroEditor steps={value.steps} onChange={(steps) => onChange({ type: "macro", steps })} />}
      {value.type === "launchApp" && (
        <>
          <div className="row">
            <span className="label">{tr("应用", "App")}</span>
            <input className="grow" value={value.path} placeholder={onMac() ? tr("Terminal 或 /Applications/Cursor.app", "Terminal or /Applications/Cursor.app") : tr("C:\\Program Files\\…\\app.exe 或快捷方式", "C:\\Program Files\\…\\app.exe or a shortcut")} onChange={(e) => onChange({ ...value, path: e.target.value })} />
            <button
              onClick={async () => {
                const p = await open({ multiple: false, directory: false });
                if (typeof p === "string") onChange({ ...value, path: p });
              }}
            >
              {tr("浏览…", "Browse…")}
            </button>
          </div>
          <div className="row">
            <span className="label">{tr("参数", "Arguments")}</span>
            <input
              className="grow"
              value={value.args.join(" ")}
              placeholder={tr("可选，用空格分隔", "Optional, space separated")}
              onChange={(e) => onChange({ ...value, args: e.target.value.split(" ").filter(Boolean) })}
            />
          </div>
        </>
      )}
      {value.type === "openUrl" && (
        <div className="row">
          <span className="label">{tr("网址", "URL")}</span>
          <input className="grow" value={value.url} onChange={(e) => onChange({ type: "openUrl", url: e.target.value })} />
          {!/^https?:\/\//i.test(value.url) && <span className="bad">{tr("要以 http:// 或 https:// 开头", "Must start with http:// or https://")}</span>}
        </div>
      )}
      {value.type !== "none" && (
        <div className="row">
          <button className="ghost" disabled={!!testing || !permOk("accessibility")} onClick={test} title={permOk("accessibility") ? "" : tr("辅助功能权限未开启", "Accessibility access is off")}>
            {testing ? tr(`${testing} 秒后执行，请切到目标窗口…`, `Runs in ${testing} s, switch to the target window…`) : tr("试运行", "Test run")}
          </button>
          <span className="hint">{tr("试运行直接用草稿里的设置，不需要先同步", "Test run uses the draft settings; no sync needed")}</span>
        </div>
      )}
    </fieldset>
  );
}
