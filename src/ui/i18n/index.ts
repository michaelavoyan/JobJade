import { useCallback } from "react";
import { create } from "zustand";
import { he } from "./he.ts";
import { ru } from "./ru.ts";
import { readLocal } from "../storage.ts";

export type Locale = "en" | "he" | "ru";

const KEY = "jobjade.locale.v1";

export const LOCALE_META: Record<Locale, { flag: string; name: string; short: string }> = {
  en: { flag: "🇺🇸", name: "English", short: "EN" },
  he: { flag: "🇮🇱", name: "עברית", short: "HE" },
  ru: { flag: "🇷🇺", name: "Русский", short: "RU" },
};

function storedLocale(): Locale {
  try {
    const value = readLocal(KEY);
    if (value === "en" || value === "he" || value === "ru") return value;
  } catch {
    /* private mode */
  }
  return "en";
}

function applyLocale(locale: Locale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
  document.documentElement.dir = locale === "he" ? "rtl" : "ltr";
}

const dictionaries: Record<"he" | "ru", Record<string, string>> = { he, ru };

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

const initial = storedLocale();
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
