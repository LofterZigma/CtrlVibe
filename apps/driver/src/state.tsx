import { listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LightCmd, ScreenFrame } from "@shared/protocol";
import {
  api,
  errText,
  setPlatform,
  type Config,
  type DeviceInput,
  type Mode,
  type PermId,
  type Permission,
  type Settings,
  type SourceStatus,
  type View,
} from "./api";
import { applyTheme, setLang } from "./i18n";
import { tr } from "./i18n";

export type Selection =
  | { kind: "key"; index: number; chord?: number }
  | { kind: "knob" }
  | { kind: "switch" }
  | { kind: "lights" }
  | { kind: "screen" }
  | { kind: "mode" }
  | { kind: "voice" }
  | { kind: "settings" };

export const SELECTION_LABEL = (s: Selection) =>
  s.kind === "key" ? tr(`按键 K${s.index + 1}`, `Key K${s.index + 1}`) : { knob: tr("旋钮", "Knob"), switch: tr("拨杆", "Switch"), lights: tr("灯条", "Light bar"), screen: tr("屏幕", "Screen"), mode: tr("模式", "Modes"), voice: tr("录音", "Recording"), settings: tr("设置", "Settings") }[s.kind];

export interface ToastItem {
  id: number;
  kind: "ok" | "warn" | "error" | "info";
  text: string;
}

interface Ctx {
  platform: string;
  view: View | null;
  frame: ScreenFrame | null;
  light: LightCmd | null;
  previewCleared: boolean;
  clearPreview: () => void;
  draft: Config | null;
  applied: Config | null;
  defaults: Config | null;
  updateDraft: (fn: (c: Config) => Config) => void;
  replaceDraft: (c: Config) => void;
  editMode: Mode | null;
  setEditModeId: (id: string) => void;
  settings: Settings | null;
  saveSettings: (s: Settings) => Promise<void>;
  setSettingsLocal: (s: Settings) => void;
  perms: Permission[];
  permOk: (id: PermId) => boolean;
  permWhy: (id: PermId) => string;
  voice: SourceStatus | null;
  refreshVoice: () => void;
  selection: Selection;
  select: (s: Selection) => void;
  toasts: ToastItem[];
  toast: (kind: ToastItem["kind"], text: string) => void;
  lastInput: { ev: DeviceInput; at: number } | null;
  pressed: Set<string>;
  quitAsked: boolean;
  setQuitAsked: (v: boolean) => void;
  reloadConfig: () => Promise<void>;
}

const C = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const v = useContext(C);
  if (!v) throw new Error("useApp 必须在 AppProvider 里用");
  return v;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [platform, setPlatformState] = useState("windows");
  const [view, setView] = useState<View | null>(null);
  const [frame, setFrame] = useState<ScreenFrame | null>(null);
  const [light, setLight] = useState<LightCmd | null>(null);
  const [previewCleared, setPreviewCleared] = useState(false);
  const [draft, setDraft] = useState<Config | null>(null);
  const [applied, setApplied] = useState<Config | null>(null);
  const [defaults, setDefaults] = useState<Config | null>(null);
  const [editModeId, setEditModeId] = useState<string>("");
  const [settings, setSettingsLocal] = useState<Settings | null>(null);
  const [perms, setPerms] = useState<Permission[]>([]);
  const [voice, setVoice] = useState<SourceStatus | null>(null);
  const [selection, select] = useState<Selection>({ kind: "key", index: 0 });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [lastInput, setLastInput] = useState<{ ev: DeviceInput; at: number } | null>(null);
  const [pressed, setPressed] = useState<Set<string>>(new Set());
  const [quitAsked, setQuitAsked] = useState(false);
  const toastId = useRef(0);
  const viewRef = useRef<View | null>(null);
  viewRef.current = view;

  const toast = useCallback((kind: ToastItem["kind"], text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-4), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 6000 : 3500);
  }, []);

  const reloadConfig = useCallback(async () => {
    const c = await api.config();
    setDraft(c.draft);
    setApplied(c.applied);
    setDefaults(c.defaults);
  }, []);

  const refreshVoice = useCallback(() => {
    api.voiceStatus().then(setVoice).catch(() => {});
  }, []);

  // 初始加载与事件订阅
  useEffect(() => {
    const offs: Array<() => void> = [];
    api.platform().then((p) => {
      setPlatform(p);
      setPlatformState(p);
    });
    api.view().then(setView);
    api.output().then(([f, l]) => {
      setFrame(f);
      setLight(l);
    });
    reloadConfig();
    api.settings().then((s) => {
      setSettingsLocal(s);
      // 后端保存的设置为准；和本地缓存不一致时以后端为准
      applyTheme(s.ui.theme);
      setLang(s.ui.language);
    });
    refreshVoice();

    listen<View>("core://state", (e) => setView(e.payload)).then((f) => offs.push(f));
    listen<ScreenFrame | null>("core://screen", (e) => {
      setFrame(e.payload);
      setPreviewCleared(false);
    }).then((f) => offs.push(f));
    listen<LightCmd | null>("core://light", (e) => setLight(e.payload)).then((f) => offs.push(f));
    listen<{ kind: ToastItem["kind"]; text: string }>("core://toast", (e) => toast(e.payload.kind, e.payload.text)).then((f) =>
      offs.push(f),
    );
    listen<DeviceInput>("core://input", (e) => {
      const ev = e.payload;
      setLastInput({ ev, at: Date.now() });
      const id = ev.t === "key" ? `k${ev.id}` : ev.t === "record" ? "rec" : ev.t === "knobPress" ? "knob" : null;
      if (id && "down" in ev) {
        setPressed((p) => {
          const n = new Set(p);
          if (ev.down) n.add(id);
          else n.delete(id);
          return n;
        });
      }
      // 界面接管时，按哪个部件就选中哪个
      if (viewRef.current?.control === "editing") {
        if (ev.t === "key" && ev.down) select({ kind: "key", index: ev.id });
        else if (ev.t === "knob" || (ev.t === "knobPress" && ev.down)) select({ kind: "knob" });
        else if (ev.t === "switch") select({ kind: "switch" });
      }
    }).then((f) => offs.push(f));
    listen("core://quit-requested", () => setQuitAsked(true)).then((f) => offs.push(f));
    return () => offs.forEach((f) => f());
  }, [reloadConfig, refreshVoice, toast]);

  // 权限做成实时状态：每 2 秒查一次
  useEffect(() => {
    let alive = true;
    const tick = () => api.permissions().then((p) => alive && setPerms(p)).catch(() => {});
    tick();
    const t = setInterval(tick, 2000);
    const v = setInterval(refreshVoice, 4000);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(v);
    };
  }, [refreshVoice]);

  const replaceDraft = useCallback(
    (c: Config) => {
      setDraft(c);
      api.setDraft(c).catch((e) => toast("error", errText(e)));
    },
    [toast],
  );

  const updateDraft = useCallback(
    (fn: (c: Config) => Config) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = fn(structuredClone(prev));
        api.setDraft(next).catch((e) => toast("error", errText(e)));
        return next;
      });
    },
    [toast],
  );

  const saveSettings = useCallback(
    async (s: Settings) => {
      try {
        const saved = await api.setSettings(s);
        setSettingsLocal(saved);
        refreshVoice();
      } catch (e) {
        toast("error", errText(e));
      }
    },
    [refreshVoice, toast],
  );

  const permOk = useCallback(
    (id: PermId) => {
      const p = perms.find((x) => x.id === id);
      return !p || !(p.status === "denied" || p.status === "notDetermined");
    },
    [perms],
  );
  const permWhy = useCallback(
    (id: PermId) => {
      const p = perms.find((x) => x.id === id);
      return p ? tr(`${p.name}权限未开启`, `${p.name} access is off`) : "";
    },
    [perms],
  );

  const editMode = useMemo(() => {
    if (!draft) return null;
    const id = editModeId || view?.activeMode || "";
    return draft.modes.find((m) => m.id === id) ?? draft.modes[0] ?? null;
  }, [draft, editModeId, view?.activeMode]);

  // 键盘上用旋钮换了工具时，界面跟着切过去
  const lastActive = useRef("");
  useEffect(() => {
    if (view?.activeMode && view.activeMode !== lastActive.current) {
      lastActive.current = view.activeMode;
      setEditModeId(view.activeMode);
    }
  }, [view?.activeMode]);

  const value: Ctx = {
    platform,
    view,
    frame,
    light,
    previewCleared,
    clearPreview: () => setPreviewCleared(true),
    draft,
    applied,
    defaults,
    updateDraft,
    replaceDraft,
    editMode,
    setEditModeId,
    settings,
    saveSettings,
    setSettingsLocal,
    perms,
    permOk,
    permWhy,
    voice,
    refreshVoice,
    selection,
    select,
    toasts,
    toast,
    lastInput,
    pressed,
    quitAsked,
    setQuitAsked,
    reloadConfig,
  };
  return <C.Provider value={value}>{children}</C.Provider>;
}

/** 在草稿里改当前编辑的模式 */
export function useModeUpdater() {
  const { updateDraft, editMode } = useApp();
  return useCallback(
    (fn: (m: Mode) => void) => {
      if (!editMode) return;
      updateDraft((c) => {
        const m = c.modes.find((x) => x.id === editMode.id);
        if (m) fn(m);
        return c;
      });
    },
    [editMode, updateDraft],
  );
}
