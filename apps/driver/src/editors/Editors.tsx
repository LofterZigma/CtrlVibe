import { type LightEffect, type LightState } from "@shared/protocol";
import { describeAction, LIGHT_EFFECT_LABEL, LIGHT_STATE_LABEL, ROUTE_LABEL, type Action, type LightsConfig, type VoiceRoute } from "../api";
import { useApp, useModeUpdater } from "../state";
import { ActionEditor } from "./ActionEditor";
import { LightText, ScreenInfo, Swatch } from "../components/Widgets";
import { tr } from "../i18n";
import { Select } from "../components/Select";
import { useEffect, useRef, useState } from "react";
import type { Logo } from "@shared/protocol";
import { IconCropper } from "./IconCropper";
import { PresetIcons } from "./PresetIcons";
import { PetSection } from "./Pets";
import { iconCanvas } from "@shared/lcd";

function Locked() {
  const { view } = useApp();
  if (view?.control === "editing") return null;
  return <div className="locked">{tr("点上方「编辑配置」后才能修改。改动先存在本地，点「同步」才写进键盘。", "Click \"Edit config\" above to make changes. Changes stay local until you sync.")}</div>;
}

function useEditable() {
  const { view } = useApp();
  return view?.control === "editing";
}

function KeyEditor({ index }: { index: number }) {
  const { editMode, applied } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!editMode) return null;
  const k = editMode.keys[index];
  const syncedMode = applied?.modes.find((m) => m.id === editMode.id);
  const changed = JSON.stringify(syncedMode?.keys[index]) !== JSON.stringify(k);
  return (
    <fieldset disabled={!editable}>
      <h3>
        {tr("按键 K", "Key K")}
        {index + 1}
        <span className="spacer" />
        {changed && <span className="badge warn">{tr("未同步", "Unsynced")}</span>}
      </h3>
      <div className="row">
        <span className="label">{tr("名称", "Name")}</span>
        <input
          value={k.label}
          maxLength={12}
          placeholder={tr("显示在界面和键盘存储里", "Shown here and stored on the keyboard")}
          onChange={(e) => update((m) => (m.keys[index].label = e.target.value))}
        />
      </div>
      <ActionEditor value={k.action} onChange={(a) => update((m) => (m.keys[index].action = a))} />
    </fieldset>
  );
}

function ChordEditor({ index }: { index: number }) {
  const { editMode, select } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!editMode) return null;
  const chords = editMode.chords ?? [];
  const keyIds = Array.from({ length: editMode.keys.length }, (_, i) => i);
  const sig = (ks: number[]) => [...ks].sort((a, b) => a - b).join(",");
  return (
    <div>
      <fieldset disabled={!editable}>
        <h3>
          {tr("组合键 ", "Chord ")}
          {index + 1}
          <span className="spacer" />
        </h3>
        <p className="hint">
          {tr(
            "同时按下勾选的几个键时，执行下面的动作，不再触发各键自己的动作。也可以把动作设为「无」，只把它当作一层：按住期间，再按其他键会改为执行指定动作（例如按住 K4+K7，再按 K8 = Ctrl+C）。判定窗口约 60 毫秒，要在这个时间内按齐。",
            "Pressing the checked keys together runs the action below instead of each key's own action. Set the action to None to use the chord only as a layer: while it is held, other keys run the actions you list (e.g. hold K4+K7, then K8 = Ctrl+C). The keys must go down within about 60 ms."
          )}
        </p>
        {chords.map((c, i) => {
          if (i !== index) return null;
          const dup = c.keys.length >= 2 && chords.some((o, j) => j < i && sig(o.keys) === sig(c.keys));
          const free = keyIds.find((k) => !c.keys.includes(k) && !c.then.some((t) => t.key === k));
          return (
            <div key={i} style={{ borderTop: "1px solid rgba(128,128,128,.25)", paddingTop: 10, marginTop: 10 }}>
              <div className="row">
                <span className="label">{tr("同时按下", "Press together")}</span>
                <div className="mods">
                  {keyIds.map((k) => (
                    <label key={k} className={`mod ${c.keys.includes(k) ? "on" : ""}`}>
                      <input
                        type="checkbox"
                        checked={c.keys.includes(k)}
                        onChange={() =>
                          update((m) => {
                            const x = m.chords[i];
                            x.keys = x.keys.includes(k) ? x.keys.filter((y) => y !== k) : [...x.keys, k].sort((a, b) => a - b);
                            x.then = x.then.filter((t) => !x.keys.includes(t.key));
                          })
                        }
                      />
                      K{k + 1}
                    </label>
                  ))}
                </div>
                <span className="spacer" />
                <button className="icon" title={tr("删除组合", "Delete chord")} onClick={() => { update((m) => { m.chords.splice(i, 1); }); select({ kind: "key", index: 0 }); }}>
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                    <line x1="2" y1="2" x2="10" y2="10" />
                    <line x1="10" y1="2" x2="2" y2="10" />
                  </svg>
                </button>
              </div>
              {c.keys.length < 2 && <div className="bad">{tr("至少勾选两个键，否则保存时会被丢弃", "Pick at least two keys, otherwise it is dropped on save")}</div>}
              {dup && <div className="bad">{tr("和上面的组合重复，保存时只保留第一条", "Duplicate of an earlier chord; only the first is kept")}</div>}
              <div className="row">
                <span className="label">{tr("名称", "Name")}</span>
                <input value={c.label} maxLength={12} placeholder={tr("可选", "Optional")} onChange={(e) => update((m) => { m.chords[i].label = e.target.value; })} />
              </div>
              <ActionEditor value={c.action} onChange={(a) => update((m) => { m.chords[i].action = a; })} />
              <div className="row">
                <span className="label">{tr("按住期间", "While held")}</span>
                <span className="hint">{tr("这些键改为执行下面的动作", "These keys run the actions below")}</span>
                <span className="spacer" />
                <button
                  disabled={free === undefined}
                  onClick={() => update((m) => { m.chords[i].then.push({ key: free ?? 0, action: { type: "combo", mods: ["mod"], key: "c" } }); })}
                >
                  {tr("+ 添加", "+ Add")}
                </button>
              </div>
              {c.then.map((t, j) => (
                <div key={j} className="row" style={{ alignItems: "flex-start" }}>
                  <Select value={String(t.key)} onChange={(e) => update((m) => { m.chords[i].then[j].key = Number(e.target.value); })}>
                    {keyIds
                      .filter((k) => k === t.key || (!c.keys.includes(k) && !c.then.some((o) => o.key === k)))
                      .map((k) => (
                        <option key={k} value={String(k)}>K{k + 1}</option>
                      ))}
                  </Select>
                  <ActionEditor value={t.action} allowNone={false} onChange={(a) => update((m) => { m.chords[i].then[j].action = a; })} />
                  <button className="icon" title={tr("删除", "Delete")} onClick={() => update((m) => { m.chords[i].then.splice(j, 1); })}>✕</button>
                </div>
              ))}
            </div>
          );
        })}
      </fieldset>
    </div>
  );
}

export function KeysPage() {
  const { editMode, applied, selection, select, pressed, permOk } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!editMode) return null;
  const synced = applied?.modes.find((m) => m.id === editMode.id);
  const current = selection.kind === "key" ? selection.index : 0;
  const chords = editMode.chords ?? [];
  const chordIdx = selection.kind === "key" && selection.chord !== undefined && chords[selection.chord] ? selection.chord : undefined;
  return (
    <div className="editor">
      <h2>
        {tr("按键", "Keys")} <small>· {editMode.name}</small>
      </h2>
      <Locked />
      {!permOk("accessibility") && <div className="banner bad">{tr("辅助功能权限未开启：按键映射暂时不会执行。在右侧「权限」里点一下去开启。", "Accessibility access is off, so key mappings won't run. Turn it on under Permissions on the right.")}</div>}
      <div className="card">
        <table className="table rows">
          <thead>
            <tr>
              <th style={{ width: 76 }}>{tr("按键", "Keys")}</th>
              <th style={{ width: 132 }}>{tr("名称", "Name")}</th>
              <th>{tr("动作", "Action")}</th>
              <th style={{ width: 74 }}></th>
            </tr>
          </thead>
          <tbody>
            {editMode.keys.map((k, i) => {
              const changed = synced && JSON.stringify(synced.keys[i]) !== JSON.stringify(k);
              return (
                <tr key={i} className={`${chordIdx === undefined && current === i ? "sel" : ""} ${pressed.has(`k${i}`) ? "hit" : ""}`} onClick={() => select({ kind: "key", index: i })}>
                  <td className="mono">K{i + 1}</td>
                  <td>{k.label || <span className="muted">{tr("未命名", "Unnamed")}</span>}</td>
                  <td className={k.action.type === "none" ? "muted" : ""}>{describeAction(k.action)}</td>
                  <td className="right">{changed && <span className="badge warn">{tr("未同步", "Unsynced")}</span>}</td>
                </tr>
              );
            })}
            {chords.map((c, ci) => {
              const changed = synced && JSON.stringify(synced.chords?.[ci]) !== JSON.stringify(c);
              return (
                <tr key={`c${ci}`} className={chordIdx === ci ? "sel" : ""} onClick={() => select({ kind: "key", index: c.keys[0] ?? 0, chord: ci })}>
                  <td className="mono">{c.keys.map((k) => `K${k + 1}`).join("+") || "—"}</td>
                  <td>{c.label || <span className="muted">{tr("组合", "Chord")}</span>}</td>
                  <td className={c.action.type === "none" ? "muted" : ""}>
                    {describeAction(c.action)}
                    {c.then.length > 0 && <span className="muted">{tr(` · 按住时改写 ${c.then.length} 个键`, ` · remaps ${c.then.length} key(s) while held`)}</span>}
                  </td>
                  <td className="right" style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
                    {changed && <span className="badge warn">{tr("未同步", "Unsynced")}</span>}
                    <button
                      className="icon"
                      title={tr("删除组合", "Delete chord")}
                      disabled={!editable}
                      onClick={(e) => {
                        e.stopPropagation();
                        update((m) => { m.chords.splice(ci, 1); });
                        select({ kind: "key", index: 0 });
                      }}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                        <line x1="2" y1="2" x2="10" y2="10" />
                        <line x1="10" y1="2" x2="2" y2="10" />
                      </svg>
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8 }}>
          <button
            disabled={!editable}
            onClick={() => {
              update((m) => {
                (m.chords ??= []).push({ keys: [], label: "", action: { type: "key", key: "enter" }, then: [] });
              });
              select({ kind: "key", index: 0, chord: chords.length });
            }}
          >
            {tr("+ 添加组合键", "+ Add chord")}
          </button>
        </div>
      </div>
      {chordIdx === undefined ? <KeyEditor index={current} /> : <ChordEditor index={chordIdx} />}
    </div>
  );
}

export function KnobEditor() {
  const { draft, editMode, updateDraft } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!draft || !editMode) return null;
  const knob = draft.knob;
  const setKnob = (fn: (k: typeof knob) => void) =>
    updateDraft((c) => {
      fn(c.knob);
      return c;
    });
  return (
    <div className="editor">
      <h2>{tr("旋钮", "Knob")}</h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="seg">
          <button className={knob.rotate === "aiTool" ? "on" : ""} onClick={() => setKnob((k) => (k.rotate = "aiTool"))}>
            {tr("切换 AI 工具（默认）", "Switch AI tools (default)")}
          </button>
          <button className={knob.rotate === "custom" ? "on" : ""} onClick={() => setKnob((k) => (k.rotate = "custom"))}>
            {tr("自定义动作", "Custom actions")}
          </button>
        </div>
        {knob.rotate === "aiTool" ? (
          <>
            <p className="hint">
              {tr("转动：在模式之间切换（", "Turn: switch between modes (")}{draft.modes.map((m) => m.name).join(" → ")}{tr("）。按下旋钮进入当前工具，再转动切换模型；再按一次退出（10 秒不动也会自动退出）。", "). Press to enter the current tool and turn to switch models; press again to exit (it also exits after 10 s idle).")}
            </p>
            <h3>「{editMode.name}{tr("」的模型", "\" models")}</h3>
            <div className="list">
              {editMode.models.map((md, i) => (
                <div className="list-item" key={i}>
                  <div className="row">
                    <input value={md.name} onChange={(e) => update((m) => (m.models[i].name = e.target.value))} />
                    <span className="spacer" />
                    <button
                      className="icon"
                      disabled={editMode.models.length <= 1}
                      onClick={() => update((m) => m.models.splice(i, 1))}
                      title={tr("删除", "Delete")}
                    >
                      ✕
                    </button>
                  </div>
                  <details>
                    <summary>{tr("切到这个模型时执行的动作", "Action when switching to this model")}</summary>
                    <ActionEditor value={md.action} onChange={(a) => update((m) => (m.models[i].action = a))} />
                  </details>
                </div>
              ))}
              <button onClick={() => update((m) => m.models.push({ name: tr("新模型", "New model"), action: { type: "none" } }))}>{tr("+ 添加模型", "+ Add model")}</button>
            </div>
          </>
        ) : (
          <>
            <h3>{tr("顺时针", "Clockwise")}</h3>
            <ActionEditor value={knob.cw} onChange={(a) => setKnob((k) => (k.cw = a))} />
            <h3>{tr("逆时针", "Counter-clockwise")}</h3>
            <ActionEditor value={knob.ccw} onChange={(a) => setKnob((k) => (k.ccw = a))} />
          </>
        )}
        <h3>{tr("按下", "pressed")}</h3>
        <p className="hint">
          {knob.rotate === "aiTool" ? tr("不设置时按下用来进入/退出模型选择。", "If not set, pressing enters/exits model selection.") : tr("自定义模式下按下执行这里的动作。", "In custom mode, pressing runs this action.")}
        </p>
        <ActionEditor value={knob.press} onChange={(a) => setKnob((k) => (k.press = a))} />
      </fieldset>
    </div>
  );
}

function ActionList({ actions, onChange }: { actions: Action[]; onChange: (a: Action[]) => void }) {
  return (
    <div className="list">
      {actions.length === 0 && <p className="hint">{tr("没有动作：只切换灯色和屏幕上的档位名。", "No actions: only the light color and level name change.")}</p>}
      {actions.map((a, i) => (
        <div className="list-item" key={i}>
          <div className="row">
            <b>{tr("动作", "Action")} {i + 1}</b>
            <span className="spacer" />
            <button className="icon" onClick={() => onChange(actions.filter((_, j) => j !== i))} title={tr("删除", "Delete")}>
              ✕
            </button>
          </div>
          <ActionEditor value={a} allowNone={false} onChange={(n) => onChange(actions.map((x, j) => (j === i ? n : x)))} />
        </div>
      ))}
      <button onClick={() => onChange([...actions, { type: "key", key: "enter" }])}>{tr("+ 添加动作", "+ Add action")}</button>
    </div>
  );
}

export function SwitchEditor() {
  const { editMode, view } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!editMode) return null;
  return (
    <div className="editor">
      <h2>
        {tr("拨杆", "Switch")} <small>· {editMode.name}</small>
      </h2>
      <Locked />
      <p className="hint">{tr("三档固定映射到权限档位。每档有自己的含义、灯色和一组动作，拨到这一档时依次执行。", "The three positions map to permission levels. Each has a name, a light color and actions that run when you move to it.")}</p>
      <fieldset disabled={!editable}>
        {editMode.switch.map((p, i) => (
          <div className={`switch-pos ${view?.switchPos === i ? "current" : ""}`} key={i}>
            <div className="row">
              <b>{tr("第", "Position")} {i + 1} {tr("档", "")}</b>
              {view?.switchPos === i && <span className="badge">{tr("当前", "Current")}</span>}
              <input value={p.name} maxLength={8} onChange={(e) => update((m) => (m.switch[i].name = e.target.value))} />
              <input type="color" value={p.color} onChange={(e) => update((m) => (m.switch[i].color = e.target.value))} />
            </div>
            <ActionList actions={p.actions} onChange={(a) => update((m) => (m.switch[i].actions = a))} />
          </div>
        ))}
      </fieldset>
    </div>
  );
}

const STATES: LightState[] = ["idle", "processing", "done", "error", "recording", "lowBattery"];
const EFFECTS: LightEffect[] = ["solid", "breath", "blink", "flow", "off"];

export function LightsEditor() {
  const { draft, updateDraft, editMode } = useApp();
  const editable = useEditable();
  if (!draft) return null;
  const L = draft.lights;
  const set = (fn: (l: LightsConfig) => void) =>
    updateDraft((c) => {
      fn(c.lights);
      return c;
    });
  return (
    <div className="editor">
      <h2>{tr("灯条", "Light bar")}</h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">{tr("亮度", "Brightness")}</span>
          <input type="range" min={0} max={100} value={L.brightness} onChange={(e) => set((l) => (l.brightness = Number(e.target.value)))} />
          <span className="mono">{L.brightness}%</span>
        </div>
        <div className="row">
          <span className="label">{tr("低电提醒", "Low battery")}</span>
          <input type="range" min={5} max={50} value={L.lowBatteryAt} onChange={(e) => set((l) => (l.lowBatteryAt = Number(e.target.value)))} />
          <span className="mono">≤ {L.lowBatteryAt}%</span>
        </div>
        <div className="row">
          <span className="label">{tr("定时熄灭", "Auto off")}</span>
          <select value={L.autoOffMin ?? 0} onChange={(e) => set((l) => (l.autoOffMin = Number(e.target.value)))}>
            <option value={0}>{tr("不熄灭", "Never")}</option>
            {[1, 5, 10, 30, 60, 120].map((m) => (
              <option key={m} value={m}>
                {tr(`空闲 ${m} 分钟后`, `After ${m} min idle`)}
              </option>
            ))}
          </select>
        </div>
        <label className="check">
          <input type="checkbox" checked={L.idleUsesSwitchColor} onChange={(e) => set((l) => (l.idleUsesSwitchColor = e.target.checked))} />
          {tr("空闲时用拨杆当前档位的颜色", "Use the switch position's color when idle")}
        </label>
      </fieldset>
      <p className="hint">
        {tr(
          "灯珠为 WS2812：红绿蓝各 8 位，共 1677 万色，没有白光灯芯。饱和度低的颜色（浅灰、粉彩）在灯上会发白或偏色，建议选鲜艳的颜色；亮度按比例调节，调得很低时颜色会变暗、变色。",
          "The LEDs are WS2812: 8 bits each for red, green and blue (16.7M colors), with no white emitter. Low-saturation colors (light grays, pastels) look washed out or tinted on the LEDs, so pick vivid colors. Brightness scales linearly, so very low values look dim and can shift the hue.",
        )}
      </p>
      <div className="card">
        <table className="table">
          <thead>
            <tr>
              <th>{tr("状态", "State")}</th>
              <th>{tr("颜色", "Color")}</th>
              <th>{tr("效果", "Effect")}</th>
              <th>{tr("显示为", "Shown as")}</th>
            </tr>
          </thead>
          <tbody>
            {STATES.map((s) => {
              const st = L[s];
              const useSwitch = s === "idle" && L.idleUsesSwitchColor;
              const color = useSwitch ? editMode?.switch[1]?.color ?? st.color : st.color;
              return (
                <tr key={s}>
                  <td>{LIGHT_STATE_LABEL[s]}</td>
                  <td>
                    {useSwitch ? (
                      <span className="hint">{tr("跟随拨杆", "Follows switch")}</span>
                    ) : (
                      <input type="color" value={st.color} onChange={(e) => set((l) => (l[s].color = e.target.value))} />
                    )}
                  </td>
                  <td>
                    <Select value={st.effect} onChange={(e) => set((l) => (l[s].effect = e.target.value as LightEffect))}>
                      {EFFECTS.map((f) => (
                        <option key={f} value={f}>
                          {LIGHT_EFFECT_LABEL[f]}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <Swatch color={st.effect === "off" ? "#d1d5db" : color} label={LIGHT_EFFECT_LABEL[st.effect]} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScreenEditor() {
  const { draft, updateDraft, frame, light, previewCleared, view } = useApp();
  const editable = useEditable();
  const S = draft?.screen;
  if (!draft || !S) return null;
  const set = (fn: (s: NonNullable<typeof S>) => void) =>
    updateDraft((c) => {
      fn(c.screen);
      return c;
    });
  return (
    <div className="editor">
      <h2>{tr("屏幕", "Screen")}</h2>
      <Locked />
      <p className="hint">{tr("1.14 英寸彩屏，240×135。内容全部由电脑下发；断线时键盘只显示「未连接」。", "1.14\" color screen, 240×135. All content comes from the computer; when disconnected the keyboard only shows \"Not connected\".")}</p>
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">{tr("亮度", "Brightness")}</span>
          <input type="range" min={5} max={100} value={S.brightness} onChange={(e) => set((s) => (s.brightness = Number(e.target.value)))} />
          <span className="mono">{S.brightness}%</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={S.clock24h} onChange={(e) => set((s) => (s.clock24h = e.target.checked))} />
          {tr("24 小时制时钟", "24-hour clock")}
        </label>
        <div className="row">
          <span className="label">{tr("最下面一行", "Bottom line")}</span>
          <select value={S.bottom ?? "record"} onChange={(e) => set((s) => (s.bottom = e.target.value as typeof S.bottom))}>
            <option value="record">{tr("Record 待命（默认）", "Record Ready (default)")}</option>
            <option value="codexQuota">{tr("Codex 剩余额度", "Codex quota left")}</option>
            <option value="codexUsage">{tr("Codex 今日用量", "Codex usage today")}</option>
            <option value="claudeUsage">{tr("Claude Code 今日用量", "Claude Code usage today")}</option>
            <option value="custom">{tr("自定义", "Custom")}</option>
          </select>
        </div>
        {S.bottom === "custom" && (
          <div className="row">
            <span className="label">{tr("自定义文字", "Custom text")}</span>
            <input type="text" maxLength={60} value={S.bottomText ?? ""} placeholder="Codex {codex5h} · Claude {claudeToday}" onChange={(e) => set((s) => (s.bottomText = e.target.value))} />
          </div>
        )}
        <p className="hint">
          {tr(
            "只在空闲时显示；录音、处理中、出错时仍显示状态。每分钟读取一次本机 CLI 日志。Claude Code 本地没有额度数据，只能显示用量。自定义可用：{codex5h} 5 小时剩余、{codexWeek} 本周剩余、{codexReset} 5 小时额度重置时间、{codexToday} Codex 今日 token、{claudeToday} Claude 今日 token。",
            "Shown only when idle; recording, processing and errors still take over. Local CLI logs are read once a minute. Claude Code keeps no quota data locally, so only usage is shown. Custom placeholders: {codex5h} 5-hour left, {codexWeek} weekly left, {codexReset} 5-hour reset time, {codexToday} Codex tokens today, {claudeToday} Claude tokens today."
          )}
        </p>
      </fieldset>
      <section className="block">
        <h3>{tr("宠物", "Pet")}</h3>
        <PetSection />
      </section>
      <section className="block">
        <h3>{tr("键盘当前显示", "Showing on the keyboard now")}</h3>
        {previewCleared && view?.link ? <p className="hint">{tr("已清空，等待下一次刷新。", "Cleared; waiting for the next update.")}</p> : <ScreenInfo frame={view?.link ? frame : null} />}
      </section>
      <section className="block">
        <h3>{tr("灯条当前状态", "Light bar now")}</h3>
        <LightText light={view?.link ? light : null} />
      </section>
    </div>
  );
}

export function ModeEditor() {
  const [cropping, setCropping] = useState(false);
  const { draft, editMode, updateDraft, applied, defaults, setEditModeId } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!draft || !editMode) return null;
  const inApplied = !!applied?.modes.find((m) => m.id === editMode.id);
  return (
    <div className="editor">
      <h2>
        {tr("模式", "Modes")} <small>· {editMode.name}</small>
        {!inApplied && <span className="badge warn">{tr("新建，未同步", "New, unsynced")}</span>}
      </h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">{tr("名称", "Name")}</span>
          <input value={editMode.name} maxLength={16} onChange={(e) => update((m) => (m.name = e.target.value))} />
        </div>
        <div className="row">
          <span className="label">{tr("语音键走向", "Voice output")}</span>
          <Select value={editMode.voiceRoute} onChange={(e) => update((m) => (m.voiceRoute = e.target.value as VoiceRoute))}>
            {(Object.keys(ROUTE_LABEL) as VoiceRoute[]).map((r) => (
              <option key={r} value={r}>
                {ROUTE_LABEL[r]}
              </option>
            ))}
          </Select>
        </div>
        <div className="row">
          <span className="label">{tr("屏幕标志", "Screen logo")}</span>
          <div className="seg small">
            {(["builtin", "none", "custom"] as Logo[]).map((l) => (
              <button
                key={l}
                className={editMode.logo === l ? "on" : ""}
                onClick={() => (l === "custom" && !editMode.icon ? setCropping(true) : update((m) => (m.logo = l)))}
              >
                {l === "builtin" ? tr("内置", "Built-in") : l === "none" ? tr("不显示", "None") : tr("自定义", "Custom")}
              </button>
            ))}
          </div>
        </div>
        <PresetIcons
          current={editMode.icon}
          onPick={(b64) => update((m) => { m.icon = b64; m.logo = "custom"; })}
        />
        {editMode.icon && (
          <div className="row">
            <span className="label" />
            <LogoThumb b64={editMode.icon} />
            <button onClick={() => setCropping(true)}>{tr("更换图片…", "Change image…")}</button>
            <button onClick={() => update((m) => { m.icon = ""; if (m.logo === "custom") m.logo = "builtin"; })}>{tr("移除图片", "Remove")}</button>
          </div>
        )}
        <p className="hint">{tr("小屏幕上模式名左侧的小图标。内置图标按名称匹配（Claude / Cursor / Codex）；预选图标点一下即设为自定义。", "The small icon left of the mode name on the keyboard screen. Built-in icons match by name (Claude / Cursor / Codex); click a preset icon to use it as custom.")}</p>
        <h3>{tr("切换到这个模式时执行", "Run when switching to this mode")}</h3>
        <ActionEditor value={editMode.onActivate} onChange={(a) => update((m) => (m.onActivate = a))} />
        <div className="row gap-top">
          <button
            onClick={() => {
              const id = `mode-${Date.now().toString(36)}`;
              updateDraft((c) => {
                c.modes.push({ ...structuredClone(editMode), id, name: tr(`${editMode.name} 副本`, `${editMode.name} copy`) });
                return c;
              });
              setEditModeId(id);
            }}
          >
            {tr("复制为新模式", "Duplicate mode")}
          </button>
          {defaults?.modes.some((m) => m.id === editMode.id) && (
            <button
              onClick={() =>
                updateDraft((c) => {
                  const d = defaults.modes.find((m) => m.id === editMode.id)!;
                  c.modes = c.modes.map((m) => (m.id === d.id ? structuredClone(d) : m));
                  return c;
                })
              }
            >
              {tr("恢复预设", "Restore preset")}
            </button>
          )}
          <button
            className="danger"
            disabled={draft.modes.length <= 1}
            onClick={() => {
              updateDraft((c) => {
                c.modes = c.modes.filter((m) => m.id !== editMode.id);
                return c;
              });
              setEditModeId(draft.modes.find((m) => m.id !== editMode.id)?.id ?? "");
            }}
          >
            {tr("删除这个模式", "Delete mode")}
          </button>
        </div>
      </fieldset>
      {cropping && (
        <IconCropper
          onClose={() => setCropping(false)}
          onApply={(b64) => {
            update((m) => {
              m.icon = b64;
              m.logo = "custom";
            });
            setCropping(false);
          }}
        />
      )}
    </div>
  );
}

function LogoThumb({ b64 }: { b64: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = iconCanvas(b64);
    const g = ref.current?.getContext("2d");
    if (!c || !g) return;
    g.imageSmoothingEnabled = false;
    g.drawImage(c, 0, 0, 48, 48);
  }, [b64]);
  return <canvas ref={ref} width={48} height={48} className="logo-thumb" />;
}
