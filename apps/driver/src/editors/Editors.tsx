import { type LightEffect, type LightState } from "@shared/protocol";
import { describeAction, LIGHT_EFFECT_LABEL, LIGHT_STATE_LABEL, ROUTE_LABEL, type Action, type LightsConfig, type VoiceRoute } from "../api";
import { useApp, useModeUpdater } from "../state";
import { ActionEditor } from "./ActionEditor";
import { LightText, ScreenInfo, Swatch } from "../components/Widgets";
import { tr } from "../i18n";

function Locked() {
  const { view } = useApp();
  if (view?.control === "editing") return null;
  return <div className="locked">{tr("点上方「编辑配置」后才能修改。改动先存在本地，点「同步」才写进键盘。", "Click \"Edit config\" above to make changes. Changes stay local until you sync.")}</div>;
}

function useEditable() {
  const { view } = useApp();
  return view?.control === "editing";
}

export function KeyEditor({ index }: { index: number }) {
  const { editMode, applied, permOk } = useApp();
  const update = useModeUpdater();
  const editable = useEditable();
  if (!editMode) return null;
  const k = editMode.keys[index];
  const syncedMode = applied?.modes.find((m) => m.id === editMode.id);
  const changed = JSON.stringify(syncedMode?.keys[index]) !== JSON.stringify(k);
  return (
    <div className="editor">
      <h2>
        {tr("按键 K", "Key K")}{index + 1} <small>· {editMode.name}</small>
        {changed && <span className="badge warn">{tr("未同步", "Unsynced")}</span>}
      </h2>
      <Locked />
      {!permOk("accessibility") && <div className="banner bad">{tr("辅助功能权限未开启：按键映射暂时不会执行。在右侧「权限」里点一下去开启。", "Accessibility access is off, so key mappings won't run. Turn it on under Permissions on the right.")}</div>}
      <fieldset disabled={!editable}>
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
    </div>
  );
}

export function KeysPage() {
  const { editMode, applied, selection, select, pressed } = useApp();
  if (!editMode) return null;
  const synced = applied?.modes.find((m) => m.id === editMode.id);
  const current = selection.kind === "key" ? selection.index : 0;
  return (
    <>
      <div className="card">
        <table className="table rows">
          <thead>
            <tr>
              <th style={{ width: 56 }}>{tr("按键", "Keys")}</th>
              <th style={{ width: 160 }}>{tr("名称", "Name")}</th>
              <th>{tr("动作", "Action")}</th>
              <th style={{ width: 80 }}></th>
            </tr>
          </thead>
          <tbody>
            {editMode.keys.map((k, i) => {
              const changed = synced && JSON.stringify(synced.keys[i]) !== JSON.stringify(k);
              return (
                <tr key={i} className={`${current === i ? "sel" : ""} ${pressed.has(`k${i}`) ? "hit" : ""}`} onClick={() => select({ kind: "key", index: i })}>
                  <td className="mono">K{i + 1}</td>
                  <td>{k.label || <span className="muted">{tr("未命名", "Unnamed")}</span>}</td>
                  <td className={k.action.type === "none" ? "muted" : ""}>{describeAction(k.action)}</td>
                  <td className="right">{changed && <span className="badge warn">{tr("未同步", "Unsynced")}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <KeyEditor index={current} />
    </>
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
        <label className="check">
          <input type="checkbox" checked={L.idleUsesSwitchColor} onChange={(e) => set((l) => (l.idleUsesSwitchColor = e.target.checked))} />
          {tr("空闲时用拨杆当前档位的颜色", "Use the switch position's color when idle")}
        </label>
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
                    <select value={st.effect} onChange={(e) => set((l) => (l[s].effect = e.target.value as LightEffect))}>
                      {EFFECTS.map((f) => (
                        <option key={f} value={f}>
                          {LIGHT_EFFECT_LABEL[f]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <Swatch color={st.effect === "off" ? "#d1d5db" : color} label={LIGHT_EFFECT_LABEL[st.effect]} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </fieldset>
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
      </fieldset>
      <h3>{tr("键盘当前显示", "Showing on the keyboard now")}</h3>
      {previewCleared && view?.link ? <p className="muted">{tr("已清空，等待下一次刷新。", "Cleared; waiting for the next update.")}</p> : <ScreenInfo frame={view?.link ? frame : null} />}
      <h3>{tr("灯条当前状态", "Light bar now")}</h3>
      <LightText light={view?.link ? light : null} />
    </div>
  );
}

export function ModeEditor() {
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
          <select value={editMode.voiceRoute} onChange={(e) => update((m) => (m.voiceRoute = e.target.value as VoiceRoute))}>
            {(Object.keys(ROUTE_LABEL) as VoiceRoute[]).map((r) => (
              <option key={r} value={r}>
                {ROUTE_LABEL[r]}
              </option>
            ))}
          </select>
        </div>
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
    </div>
  );
}
