import { useEffect, useRef } from "react";
import { drawLcd, LCD_H, LCD_W } from "@shared/lcd";
import { LIGHT_EFFECT_LABEL, LIGHT_STATE_LABEL, type LightEffect, type LightState, type ScreenFrame } from "@shared/protocol";
import { ROUTE_LABEL, type Action, type LightsConfig, type VoiceRoute } from "../api";
import { useApp, useModeUpdater } from "../state";
import { ActionEditor } from "./ActionEditor";
import { LedStrip } from "../components/Device";

function Locked() {
  const { view } = useApp();
  if (view?.control === "editing") return null;
  return <div className="locked">点上方「编辑配置」后才能修改。改动先存在本地，点「同步」才写进键盘。</div>;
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
        按键 K{index + 1} <small>· {editMode.name}</small>
        {changed && <span className="badge warn">未同步</span>}
      </h2>
      <Locked />
      {!permOk("accessibility") && <div className="banner bad">辅助功能权限未开启：按键映射暂时不会执行。在右侧「权限」里点一下去开启。</div>}
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">名称</span>
          <input
            value={k.label}
            maxLength={12}
            placeholder="显示在界面和键盘存储里"
            onChange={(e) => update((m) => (m.keys[index].label = e.target.value))}
          />
        </div>
        <ActionEditor value={k.action} onChange={(a) => update((m) => (m.keys[index].action = a))} />
      </fieldset>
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
      <h2>旋钮</h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="seg">
          <button className={knob.rotate === "aiTool" ? "on" : ""} onClick={() => setKnob((k) => (k.rotate = "aiTool"))}>
            切换 AI 工具（默认）
          </button>
          <button className={knob.rotate === "custom" ? "on" : ""} onClick={() => setKnob((k) => (k.rotate = "custom"))}>
            自定义动作
          </button>
        </div>
        {knob.rotate === "aiTool" ? (
          <>
            <p className="hint">
              转动：在模式之间切换（{draft.modes.map((m) => m.name).join(" → ")}）。按下旋钮进入当前工具，再转动切换模型；再按一次退出（10 秒不动也会自动退出）。
            </p>
            <h3>「{editMode.name}」的模型</h3>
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
                      title="删除"
                    >
                      ✕
                    </button>
                  </div>
                  <details>
                    <summary>切到这个模型时执行的动作</summary>
                    <ActionEditor value={md.action} onChange={(a) => update((m) => (m.models[i].action = a))} />
                  </details>
                </div>
              ))}
              <button onClick={() => update((m) => m.models.push({ name: "新模型", action: { type: "none" } }))}>+ 添加模型</button>
            </div>
          </>
        ) : (
          <>
            <h3>顺时针</h3>
            <ActionEditor value={knob.cw} onChange={(a) => setKnob((k) => (k.cw = a))} />
            <h3>逆时针</h3>
            <ActionEditor value={knob.ccw} onChange={(a) => setKnob((k) => (k.ccw = a))} />
          </>
        )}
        <h3>按下</h3>
        <p className="hint">
          {knob.rotate === "aiTool" ? "不设置时按下用来进入/退出模型选择。" : "自定义模式下按下执行这里的动作。"}
        </p>
        <ActionEditor value={knob.press} onChange={(a) => setKnob((k) => (k.press = a))} />
      </fieldset>
    </div>
  );
}

function ActionList({ actions, onChange }: { actions: Action[]; onChange: (a: Action[]) => void }) {
  return (
    <div className="list">
      {actions.length === 0 && <p className="hint">没有动作：只切换灯色和屏幕上的档位名。</p>}
      {actions.map((a, i) => (
        <div className="list-item" key={i}>
          <div className="row">
            <b>动作 {i + 1}</b>
            <span className="spacer" />
            <button className="icon" onClick={() => onChange(actions.filter((_, j) => j !== i))} title="删除">
              ✕
            </button>
          </div>
          <ActionEditor value={a} allowNone={false} onChange={(n) => onChange(actions.map((x, j) => (j === i ? n : x)))} />
        </div>
      ))}
      <button onClick={() => onChange([...actions, { type: "key", key: "enter" }])}>+ 添加动作</button>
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
        拨杆 <small>· {editMode.name}</small>
      </h2>
      <Locked />
      <p className="hint">三档固定映射到权限档位。每档有自己的含义、灯色和一组动作，拨到这一档时依次执行。</p>
      <fieldset disabled={!editable}>
        {editMode.switch.map((p, i) => (
          <div className={`switch-pos ${view?.switchPos === i ? "current" : ""}`} key={i}>
            <div className="row">
              <b>第 {i + 1} 档</b>
              {view?.switchPos === i && <span className="badge">当前</span>}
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
      <h2>灯条</h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">亮度</span>
          <input type="range" min={0} max={100} value={L.brightness} onChange={(e) => set((l) => (l.brightness = Number(e.target.value)))} />
          <span className="mono">{L.brightness}%</span>
        </div>
        <div className="row">
          <span className="label">低电提醒</span>
          <input type="range" min={5} max={50} value={L.lowBatteryAt} onChange={(e) => set((l) => (l.lowBatteryAt = Number(e.target.value)))} />
          <span className="mono">≤ {L.lowBatteryAt}%</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={L.idleUsesSwitchColor} onChange={(e) => set((l) => (l.idleUsesSwitchColor = e.target.checked))} />
          空闲时用拨杆当前档位的颜色
        </label>
        <table className="lights">
          <thead>
            <tr>
              <th>状态</th>
              <th>颜色</th>
              <th>效果</th>
              <th>预览</th>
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
                      <span className="hint">跟随拨杆</span>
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
                  <td className="preview-cell">
                    <LedStrip cmd={{ state: s, color, effect: st.effect, brightness: L.brightness }} count={10} />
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

function sampleFrame(brightness: number, clock24h: boolean, tool: string, model: string, perm: string, color: string): ScreenFrame {
  const d = new Date();
  const time = clock24h
    ? `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
    : `${String(d.getHours() % 12 || 12).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
  return {
    top: { link: "usb", battery: 76, charging: false, time },
    mid: { tool, model, perm, permColor: color, modelSelect: false },
    bottom: { rec: "recording", recSecs: 12, status: "idle", message: "示例：录音中" },
    brightness,
  };
}

export function ScreenEditor() {
  const { draft, updateDraft, editMode } = useApp();
  const editable = useEditable();
  const ref = useRef<HTMLCanvasElement>(null);
  const S = draft?.screen;
  useEffect(() => {
    const ctx = ref.current?.getContext("2d");
    if (!ctx || !S || !editMode) return;
    drawLcd(ctx, sampleFrame(S.brightness, S.clock24h, editMode.name, editMode.models[0]?.name ?? "", editMode.switch[1]?.name ?? "", editMode.switch[1]?.color ?? "#888"), 0);
  }, [S, editMode]);
  if (!draft || !S) return null;
  const set = (fn: (s: NonNullable<typeof S>) => void) =>
    updateDraft((c) => {
      fn(c.screen);
      return c;
    });
  return (
    <div className="editor">
      <h2>屏幕</h2>
      <Locked />
      <p className="hint">1.14 英寸 LCD 彩屏，240×135。内容全部由电脑下发：顶部连接方式、电量、时间；中间工具名、模型名、权限档位；底部录音状态与计时、处理状态、错误提示。断线时键盘只显示「未连接」。</p>
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">亮度</span>
          <input type="range" min={5} max={100} value={S.brightness} onChange={(e) => set((s) => (s.brightness = Number(e.target.value)))} />
          <span className="mono">{S.brightness}%</span>
        </div>
        <label className="check">
          <input type="checkbox" checked={S.clock24h} onChange={(e) => set((s) => (s.clock24h = e.target.checked))} />
          24 小时制时钟
        </label>
      </fieldset>
      <div className="lcd-sample">
        <canvas ref={ref} width={LCD_W} height={LCD_H} style={{ width: LCD_W * 1.5, height: LCD_H * 1.5 }} />
        <span className="hint">样例画面（草稿设置）</span>
      </div>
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
        模式 <small>· {editMode.name}</small>
        {!inApplied && <span className="badge warn">新建，未同步</span>}
      </h2>
      <Locked />
      <fieldset disabled={!editable}>
        <div className="row">
          <span className="label">名称</span>
          <input value={editMode.name} maxLength={16} onChange={(e) => update((m) => (m.name = e.target.value))} />
        </div>
        <div className="row">
          <span className="label">语音键走向</span>
          <select value={editMode.voiceRoute} onChange={(e) => update((m) => (m.voiceRoute = e.target.value as VoiceRoute))}>
            {(Object.keys(ROUTE_LABEL) as VoiceRoute[]).map((r) => (
              <option key={r} value={r}>
                {ROUTE_LABEL[r]}
              </option>
            ))}
          </select>
        </div>
        <h3>切换到这个模式时执行</h3>
        <ActionEditor value={editMode.onActivate} onChange={(a) => update((m) => (m.onActivate = a))} />
        <div className="row gap-top">
          <button
            onClick={() => {
              const id = `mode-${Date.now().toString(36)}`;
              updateDraft((c) => {
                c.modes.push({ ...structuredClone(editMode), id, name: `${editMode.name} 副本` });
                return c;
              });
              setEditModeId(id);
            }}
          >
            复制为新模式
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
              恢复预设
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
            删除这个模式
          </button>
        </div>
      </fieldset>
    </div>
  );
}
