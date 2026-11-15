import { type LightCmd, type ScreenFrame } from "@shared/protocol";
import { LIGHT_EFFECT_LABEL, LIGHT_STATE_LABEL } from "../api";
import { tr } from "../i18n";

/** 颜色块加效果名，代替灯条动画 */
export function Swatch({ color, label }: { color: string; label?: string }) {
  return (
    <span className="swatch-wrap">
      <i className="swatch" style={{ background: color }} />
      {label}
    </span>
  );
}

export function LightText({ light }: { light: LightCmd | null }) {
  if (!light) return <span className="muted">—</span>;
  return <Swatch color={light.color} label={`${LIGHT_STATE_LABEL[light.state]} · ${LIGHT_EFFECT_LABEL[light.effect]}`} />;
}

const STATUS: Record<ScreenFrame["bottom"]["status"], string> = {
  idle: tr("空闲", "Idle"),
  processing: tr("处理中", "Processing"),
  done: tr("完成", "Done"),
  error: tr("出错", "Error"),
};

/** 键盘屏幕当前显示的内容，按需求文档的顶部/中间/底部三栏列出 */
export function ScreenInfo({ frame }: { frame: ScreenFrame | null }) {
  if (!frame) {
    return <p className="muted">{tr("键盘未连接，屏幕显示「未连接」。", "Keyboard not connected; its screen shows \"Not connected\".")}</p>;
  }
  const b = frame.bottom;
  const rec =
    b.rec === "recording"
      ? tr(`录音中 ${String(Math.floor(b.recSecs / 60)).padStart(2, "0")}:${String(b.recSecs % 60).padStart(2, "0")}`, `Recording ${String(Math.floor(b.recSecs / 60)).padStart(2, "0")}:${String(b.recSecs % 60).padStart(2, "0")}`)
      : tr("未录音", "Not recording");
  return (
    <table className="table kv-table">
      <tbody>
        <tr>
          <th>{tr("顶部", "Top")}</th>
          <td>
            {frame.top.link === "usb" ? "USB" : tr("蓝牙", "Bluetooth")} {tr("· 电量", "· battery")} {frame.top.battery}%{frame.top.charging ? tr("（充电中）", " (charging)") : ""} · {frame.top.time}
          </td>
        </tr>
        <tr>
          <th>{tr("中间", "Middle")}</th>
          <td>
            {frame.mid.tool} · {frame.mid.model}
            {frame.mid.modelSelect ? tr("（正在选模型）", " (choosing model)") : ""} · <Swatch color={frame.mid.permColor} label={frame.mid.perm} />
          </td>
        </tr>
        <tr>
          <th>{tr("底部", "Bottom")}</th>
          <td>
            {rec} · {STATUS[b.status]}
            {b.message ? ` · ${b.message}` : ""}
          </td>
        </tr>
      </tbody>
    </table>
  );
}
