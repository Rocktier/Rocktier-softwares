export type Lang = "en" | "zh";

export const LOCALES = [
  { code: "en", endonym: "English" },
  { code: "zh", endonym: "中文" },
] as const;

const LANG_KEY = "rocktier.lang";

export function getInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "zh") return saved;
    const nav = typeof navigator !== "undefined" ? navigator.language || "" : "";
    return nav.toLowerCase().startsWith("zh") ? "zh" : "en";
  } catch {
    return "en";
  }
}

export function storeLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // 存储不可用时只影响下次启动的默认语言。
  }
}
