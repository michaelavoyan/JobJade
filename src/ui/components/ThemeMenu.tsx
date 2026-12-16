import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/index.ts";
import { useThemeStore, type Theme } from "../theme.ts";

const THEMES: Theme[] = ["system", "light", "dark"];
const ICONS: Record<Theme, string> = { system: "◐", light: "☀", dark: "☾" };

/** Header picker with the same System/Light/Dark choices as Settings. */
export function ThemeMenu() {
  const theme = useThemeStore((store) => store.theme);
  const setTheme = useThemeStore((store) => store.set);
  const { t } = useI18n();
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

  const label = (value: Theme) =>
    value === "system" ? t("System") : value === "light" ? t("Light") : t("Dark");

  return (
    <div className="theme-menu" ref={root}>
      <button
        type="button"
        className="ghost theme-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${t("Appearance")}: ${label(theme)}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="theme-icon" aria-hidden="true">
          {ICONS[theme]}
        </span>
        <span className="theme-label" aria-hidden="true">
          {label(theme)}
        </span>
        <span className="lang-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open ? (
        <ul className="theme-list" role="listbox" aria-label={t("Appearance")}>
          {THEMES.map((value) => (
            <li key={value} role="none">
              <button
                type="button"
                role="option"
                aria-selected={value === theme}
                className={"theme-option" + (value === theme ? " active" : "")}
                onClick={() => {
                  setTheme(value);
                  setOpen(false);
                }}
              >
                <span className="theme-icon" aria-hidden="true">
                  {ICONS[value]}
                </span>
                <span>{label(value)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
