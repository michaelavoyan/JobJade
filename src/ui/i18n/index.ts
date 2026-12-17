import { useCallback } from "react";
import { create } from "zustand";
import { he } from "./he.ts";
import { ru } from "./ru.ts";
import { ka } from "./ka.ts";
import { readLocal } from "../storage.ts";

export type Locale = "en" | "he" | "ru" | "ka";

const KEY = "jobjade.locale.v1";

export const LOCALE_META: Record<Locale, { flag: string; name: string; short: string }> = {
  en: { flag: "🇺🇸", name: "English", short: "EN" },
  he: { flag: "🇮🇱", name: "עברית", short: "HE" },
  ru: { flag: "🇷🇺", name: "Русский", short: "RU" },
  ka: { flag: "🇬🇪", name: "ქართული", short: "KA" },
};

/** First supported browser language; everything unsupported falls back to English. */
export function localeFromLanguages(languages: readonly string[]): Locale {
  for (const raw of languages) {
    const primary = String(raw).toLowerCase().split(/[-_]/)[0];
    if (primary === "he" || primary === "iw") return "he";
    if (primary === "ru") return "ru";
    if (primary === "ka") return "ka";
    if (primary === "en") return "en";
  }
  return "en";
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  const list = navigator.languages;
  if (list && list.length) return list;
  return navigator.language ? [navigator.language] : [];
}

/**
 * An explicit picker choice wins. Otherwise follow the system/browser language
 * without writing that inferred value back as a stored preference.
 */
export function detectLocale(): Locale {
  const value = readLocal(KEY);
  if (value === "en" || value === "he" || value === "ru" || value === "ka") return value;
  return localeFromLanguages(browserLanguages());
}

function applyLocale(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "he" ? "rtl" : "ltr";
}

const dictionaries: Record<"he" | "ru" | "ka", Record<string, string>> = { he, ru, ka };

export function translate(
  locale: Locale,
  key: string,
  vars?: Record<string, string | number>,
): string {
  const template = locale === "en" ? key : (dictionaries[locale][key] ?? key);
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    vars[name] === undefined ? `{${name}}` : String(vars[name]),
  );
}

interface LocaleStore {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

const initial = detectLocale();
applyLocale(initial);

export const useLocaleStore = create<LocaleStore>((set) => ({
  locale: initial,
  setLocale: (locale) => {
    try {
      localStorage.setItem(KEY, locale);
    } catch {
      /* still changes for this page */
    }
    applyLocale(locale);
    set({ locale });
  },
}));

/** Hook for components: re-renders when the language changes. */
export function useI18n() {
  const locale = useLocaleStore((store) => store.locale);
  const setLocale = useLocaleStore((store) => store.setLocale);
  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );
  return { locale, setLocale, t, rtl: locale === "he" };
}

/** For helpers outside React that run during a render cycle. */
export function tGlobal(key: string, vars?: Record<string, string | number>): string {
  return translate(useLocaleStore.getState().locale, key, vars);
}
