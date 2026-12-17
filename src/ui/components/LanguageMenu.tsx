import { useEffect, useRef, useState } from "react";
import { LOCALE_META, useI18n, type Locale } from "../i18n/index.ts";

const LOCALES: Locale[] = ["en", "he", "ru", "ka"];

export function LanguageMenu() {
  const { locale, setLocale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (next: Locale) => {
    setLocale(next);
    setOpen(false);
  };

  return (
    <div className="lang-menu" ref={root}>
      <button
        type="button"
        className="ghost lang-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t("Language")}: ${LOCALE_META[locale].name}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="lang-flag" aria-hidden="true">
          {LOCALE_META[locale].flag}
        </span>
        <span className="lang-code" aria-hidden="true">
          {LOCALE_META[locale].short}
        </span>
        <span className="lang-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <ul className="lang-list" role="listbox" aria-label={t("Language")}>
          {LOCALES.map((value) => (
            <li key={value} role="none">
              <button
                type="button"
                role="option"
                aria-selected={value === locale}
                className={"lang-option" + (value === locale ? " active" : "")}
                onClick={() => choose(value)}
              >
                <span className="lang-flag" aria-hidden="true">
                  {LOCALE_META[value].flag}
                </span>
                <span>{LOCALE_META[value].name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
