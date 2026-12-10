import { applyTheme, LANG, setLang, tr, type Lang, type Theme } from "../i18n";
import { useApp } from "../state";
import { Select } from "../components/Select";
import { DeveloperSection } from "./Developer";
import { PetSection } from "./Pets";

const LANGS: { id: Lang; label: string }[] = [
  { id: "zh", label: "简体中文" },
  { id: "en", label: "English" },
];

export function SettingsPage({ children }: { children?: React.ReactNode }) {
  const { settings, saveSettings } = useApp();
  if (!settings) return null;
  const ui = settings.ui;

  const setTheme = (theme: Theme) => {
    applyTheme(theme);
    saveSettings({ ...settings, ui: { ...ui, theme } });
  };
  const changeLang = async (language: Lang) => {
    if (language === LANG) return;
    await saveSettings({ ...settings, ui: { ...ui, language } });
    setLang(language);
  };

  return (
    <div className="editor settings">
      <h2>{tr("设置", "Settings")}</h2>

      <div className="setting">
        <div>
          <b>{tr("语言", "Language")}</b>
          <p className="hint">{tr("界面、键盘屏幕和提示信息使用的语言。切换后界面会重新加载。", "Language for the app, the keyboard screen and messages. The window reloads after switching.")}</p>
        </div>
        <Select value={ui.language} onChange={(e) => changeLang(e.target.value as Lang)}>
          {LANGS.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </Select>
      </div>

      <div className="setting">
        <div>
          <b>{tr("外观", "Appearance")}</b>
          <p className="hint">{tr("浅色、深色，或跟随系统设置。", "Light, dark, or follow the system.")}</p>
        </div>
        <div className="seg">
          {(
            [
              ["light", tr("浅色", "Light")],
              ["dark", tr("深色", "Dark")],
              ["system", tr("跟随系统", "System")],
            ] as [Theme, string][]
          ).map(([id, label]) => (
            <button key={id} className={ui.theme === id ? "on" : ""} onClick={() => setTheme(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <PetSection />
      <DeveloperSection />
      {children}
    </div>
  );
}
