// 界面语言与外观。
// 语言在页面加载时确定（很多文案在模块加载时就求值了），切换语言后重新加载页面。

export type Lang = "zh" | "en";
export type Theme = "light" | "dark" | "system";

const LANG_KEY = "ctrlvibe.lang";
const THEME_KEY = "ctrlvibe.theme";

function readLang(): Lang {
  const v = localStorage.getItem(LANG_KEY);
  return v === "en" ? "en" : "zh";
}

export const LANG: Lang = readLang();

export function tr(zh: string, en: string): string {
  return LANG === "en" ? en : zh;
}

/** 语言变了才重新加载 */
export function setLang(lang: Lang) {
  localStorage.setItem(LANG_KEY, lang);
  if (lang !== LANG) location.reload();
}

export function getTheme(): Theme {
  const v = localStorage.getItem(THEME_KEY);
  return v === "dark" || v === "system" ? v : "light";
}

const media = window.matchMedia("(prefers-color-scheme: dark)");

export function applyTheme(theme: Theme) {
  localStorage.setItem(THEME_KEY, theme);
  const dark = theme === "dark" || (theme === "system" && media.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

media.addEventListener("change", () => {
  if (getTheme() === "system") applyTheme("system");
});

// 先用上次的设置，避免启动时闪一下
applyTheme(getTheme());
document.documentElement.lang = LANG === "en" ? "en" : "zh-CN";
