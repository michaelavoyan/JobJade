import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useBusy } from "../../hooks/useBusy.ts";
import { useMarketChange, useRegionsSave } from "../../hooks/useProfileMutations.ts";
import { keys } from "../../state/queries.ts";
import { useI18n } from "../../i18n/index.ts";
import { useDebugStore } from "../../state/debug.ts";
import { trackEvent } from "../../analytics.ts";

function label(code: string): string {
  if (code === "il") return "Israel";
  if (code === "us") return "United States";
  return code.toUpperCase();
}

const REGION_LABELS: Record<string, string> = {
  center: "Center",
  north: "North",
  south: "South",
  jerusalem: "Jerusalem",
  northeast: "Northeast",
  midwest: "Midwest",
  west: "West",
};

export function MarketStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const change = useMarketChange();
  const saveRegions = useRegionsSave();
  const { t } = useI18n();
  const busy = useBusy();
  const debug = useDebugStore((store) => store.debug);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<Record<string, HTMLButtonElement | null>>({});

  const market = state.data?.market;
  const current = (market?.country ?? "").toLowerCase();
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);
  const serverRegions = state.data?.regions;
  const [areas, setAreas] = useState<string[]>(serverRegions ?? []);
  useEffect(() => {
    if (serverRegions) setAreas(serverRegions);
  }, [serverRegions]);
  const regionKeys = market?.regions ?? [];
  const saveAreas = (next: string[]) => {
    const previous = areas;
    setAreas(next);
    saveRegions.mutate(next, {
      onSuccess: () =>
        trackEvent("area_filter_used", {
          result: next.length ? "selected" : "cleared",
        }),
      onError: () => setAreas(previous),
    });
  };
  const toggleArea = (key: string) => {
    const wanted = new Set(areas);
    if (wanted.has(key)) wanted.delete(key);
    else wanted.add(key);
    saveAreas(regionKeys.filter((entry) => wanted.has(entry)));
  };

  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const note = change.isPending
    ? t("Switching…")
    : change.isError
      ? (change.error as Error).message || t("could not switch market")
      : market
        ? t("{currency} · salaries per {period}", { currency: market.currency, period: t(market.period) })
        : "";
  const marketLabel = (code: string) =>
    code === "il" ? t("Israel") : code === "us" ? t("United States") : label(code);
  const markets = state.data?.markets ?? [];
  const enabled = markets.filter((code) => code !== "us" || debug);
  const optionLabel = (code: string) =>
    code === "us" && !debug ? t("United States (coming soon)") : marketLabel(code);
  const selected = markets.includes(value) ? value : current;
  const selectedLabel = selected ? marketLabel(selected) : t("Country");

  const choose = (next: string) => {
    setOpen(false);
    trigger.current?.focus();
    if (next === value) return;
    setValue(next);
    change.mutate(next, { onError: () => setValue(current) });
  };

  const focusAt = (index: number) => {
    if (!enabled.length) return;
    const bounded = (index + enabled.length) % enabled.length;
    options.current[enabled[bounded]]?.focus();
  };

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    const start = enabled.indexOf(selected);
    const index = start === -1 ? 0 : start + (event.key === "ArrowDown" ? 1 : -1);
    requestAnimationFrame(() => focusAt(index));
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const active = (event.target as HTMLElement).dataset.market ?? selected;
    const index = enabled.indexOf(active);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusAt(index + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Home") {
      event.preventDefault();
      focusAt(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusAt(enabled.length - 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }
  };

  return (
    <div className="step">
      <h2>{t("Where")}</h2>
      <div className="market-menu" ref={root}>
        <button
          ref={trigger}
          id="market"
          type="button"
          className="market-button"
          aria-label={t("Country")}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? "market-list" : undefined}
          aria-describedby="marketStatus"
          disabled={busy}
          onClick={() => setOpen((next) => !next)}
          onKeyDown={onTriggerKey}
        >
          <span>{selectedLabel}</span>
          <span className="market-caret" aria-hidden="true">
            ▾
          </span>
        </button>
        {open ? (
          <ul
            id="market-list"
            className="market-list"
            role="listbox"
            aria-label={t("Country")}
            onKeyDown={onListKey}
          >
            {markets.map((code) => {
              const disabled = code === "us" && !debug;
              const active = code === selected;
              return (
                <li key={code} role="none">
                  <button
                    ref={(node) => {
                      options.current[code] = node;
                    }}
                    type="button"
                    role="option"
                    data-market={code}
                    aria-selected={active}
                    disabled={disabled}
                    className={"market-option" + (active ? " active" : "")}
                    onClick={() => choose(code)}
                  >
                    <span>{optionLabel(code)}</span>
                    {active ? (
                      <span className="market-check" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      <p id="marketStatus" className={"note" + (change.isError ? " bad" : "")}>
        {note}
      </p>
      {regionKeys.length ? (
        <div className="region-picker">
          <h3>{t("Area")}</h3>
          <div className="region-chips" role="group" aria-label={t("Area")}>
            {regionKeys.map((key) => {
              const active = areas.includes(key);
              return (
                <button
                  key={key}
                  type="button"
                  className={"region-chip" + (active ? " active" : "")}
                  aria-pressed={active}
                  disabled={busy}
                  onClick={() => toggleArea(key)}
                >
                  {t(REGION_LABELS[key] ?? key)}
                </button>
              );
            })}
          </div>
          <p className="note">
            {t("No area selected means everywhere. Remote and unknown locations are always included.")}
          </p>
          {saveRegions.isError ? (
            <p className="note bad">{(saveRegions.error as Error).message || t("could not save regions")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

