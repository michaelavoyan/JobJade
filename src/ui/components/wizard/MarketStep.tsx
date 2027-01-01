import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useBusy } from "../../hooks/useBusy.ts";
import {
  useMarketChange,
  useRegionsSave,
  useRemoteAbroadSave,
} from "../../hooks/useProfileMutations.ts";
import { keys } from "../../state/queries.ts";
import { useRunStore } from "../../state/run.ts";
import { useI18n } from "../../i18n/index.ts";
import { useDebugStore } from "../../state/debug.ts";
import { trackEvent } from "../../analytics.ts";
import { visibleMarketOptions } from "../../../shared/market-options.ts";

export function MarketStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const change = useMarketChange();
  const saveRegions = useRegionsSave();
  const saveRemoteAbroad = useRemoteAbroadSave();
  const { t } = useI18n();
  const busy = useBusy();
  const running = useRunStore((store) => store.status === "running");
  const otherProfileWrite =
    useIsMutating({
      mutationKey: ["profile"],
      predicate: (mutation) => mutation.options.mutationKey?.[1] !== "regions",
    }) > 0;
  const areaBusy = running || otherProfileWrite;
  const debug = useDebugStore((store) => store.debug);
  const [open, setOpen] = useState(false);
  const [regionOpen, setRegionOpen] = useState(false);
  const [regionQuery, setRegionQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const options = useRef<Record<string, HTMLButtonElement | null>>({});
  const regionRoot = useRef<HTMLDivElement>(null);
  const regionTrigger = useRef<HTMLButtonElement>(null);
  const regionSearch = useRef<HTMLInputElement>(null);

  const market = state.data?.market;
  const current = (market?.country ?? "").toLowerCase();
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);
  const serverRegions = state.data?.regions;
  const [areas, setAreas] = useState<string[]>(serverRegions ?? []);
  const savedAreas = useRef<string[]>(serverRegions ?? []);
  const pendingAreas = useRef<string[] | null>(null);
  const savingAreas = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!serverRegions) return;
    if (savingAreas.current || pendingAreas.current !== null) return;
    savedAreas.current = serverRegions;
    setAreas(serverRegions);
  }, [serverRegions]);
  const serverRemoteAbroad = state.data?.remoteAbroad;
  const [remoteAbroad, setRemoteAbroad] = useState(Boolean(serverRemoteAbroad));
  useEffect(() => {
    if (typeof serverRemoteAbroad === "boolean") setRemoteAbroad(serverRemoteAbroad);
  }, [serverRemoteAbroad]);
  const regionKeys = market?.regions ?? [];
  const areaLabels = market?.labels ?? {};
  const groupEntries = Object.entries(market?.groups ?? {})
    .map(([key, keys]) => ({
      key,
      keys: keys.filter((child) => regionKeys.includes(child)),
    }))
    .filter((group) => group.keys.length > 0);
  const flushAreas = async () => {
    if (savingAreas.current) return;
    savingAreas.current = true;
    while (pendingAreas.current !== null) {
      const next = pendingAreas.current;
      pendingAreas.current = null;
      try {
        const response = await saveRegions.mutateAsync(next);
        savedAreas.current = response.regions;
        trackEvent("area_filter_used", {
          result: response.regions.length ? "selected" : "cleared",
        });
        if (pendingAreas.current === null && mounted.current) setAreas(response.regions);
      } catch {
        pendingAreas.current = null;
        if (mounted.current) setAreas(savedAreas.current);
        break;
      }
    }
    savingAreas.current = false;
  };
  const saveAreas = (next: string[]) => {
    setAreas(next);
    pendingAreas.current = next;
    void flushAreas();
  };
  const toggleArea = (key: string) => {
    const wanted = new Set(areas);
    if (wanted.has(key)) wanted.delete(key);
    else wanted.add(key);
    saveAreas(regionKeys.filter((entry) => wanted.has(entry)));
  };
  const toggleRemoteAbroad = (next: boolean) => {
    const previous = remoteAbroad;
    setRemoteAbroad(next);
    saveRemoteAbroad.mutate(next, { onError: () => setRemoteAbroad(previous) });
  };
  const toggleGroup = (keys: string[]) => {
    const wanted = new Set(areas);
    const all = keys.length > 0 && keys.every((key) => wanted.has(key));
    for (const key of keys) {
      if (all) wanted.delete(key);
      else wanted.add(key);
    }
    saveAreas(regionKeys.filter((entry) => wanted.has(entry)));
  };
  const areaLabel = (key: string) => t(areaLabels[key] ?? key);
  const normalizedQuery = regionQuery.trim().toLowerCase();
  const filteredGroups = groupEntries
    .map((group) => ({
      ...group,
      keys: group.keys.filter((key) => {
        if (!normalizedQuery) return true;
        const label = areaLabel(key).toLowerCase();
        const configured = (areaLabels[key] ?? "").toLowerCase();
        return (
          label.includes(normalizedQuery) ||
          configured.includes(normalizedQuery) ||
          key.toLowerCase().includes(normalizedQuery)
        );
      }),
    }))
    .filter((group) => group.keys.length > 0);
  const selectedKeys = regionKeys.filter((key) => areas.includes(key));
  const summaryLabel = areas.length
    ? t(areas.length === 1 ? "{count} area selected" : "{count} areas selected", {
        count: areas.length,
      })
    : t("All areas");
  const toggleRegionMenu = () => {
    if (regionOpen) {
      setRegionOpen(false);
      return;
    }
    setRegionQuery("");
    setRegionOpen(true);
  };

  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);

  useEffect(() => {
    if (!regionOpen) return;
    regionSearch.current?.focus();
    const onPointer = (event: PointerEvent) => {
      if (!regionRoot.current?.contains(event.target as Node)) setRegionOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setRegionOpen(false);
      regionTrigger.current?.focus();
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [regionOpen]);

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
  const markets = visibleMarketOptions(state.data?.markets ?? [], debug);
  const enabled = markets.filter((option) => option.availability === "available");
  const optionLabel = (option: (typeof markets)[number]) =>
    option.availability === "available"
      ? t(option.label)
      : t("{label} (coming soon)", { label: t(option.label) });
  const selected =
    markets.find((option) => option.code === value) ??
    markets.find((option) => option.code === current);
  const selectedLabel = selected ? optionLabel(selected) : t("Country");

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
    options.current[enabled[bounded].code]?.focus();
  };

  const onTriggerKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpen(true);
    const start = enabled.findIndex((option) => option.code === selected?.code);
    const index = start === -1 ? 0 : start + (event.key === "ArrowDown" ? 1 : -1);
    requestAnimationFrame(() => focusAt(index));
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>) => {
    const activeCode = (event.target as HTMLElement).dataset.market ?? selected?.code;
    const index = enabled.findIndex((option) => option.code === activeCode);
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
            {markets.map((option) => {
              const code = option.code;
              const disabled = option.availability !== "available";
              const active = code === selected?.code;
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
                    <span>{optionLabel(option)}</span>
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
          <h3 id="region-heading">{t("Area")}</h3>
          {groupEntries.length ? (
            <div className="region-picker-menu" ref={regionRoot}>
              <button
                ref={regionTrigger}
                id="region-trigger"
                type="button"
                className="region-trigger"
                aria-haspopup="dialog"
                aria-expanded={regionOpen}
                aria-controls={regionOpen ? "region-menu" : undefined}
                aria-labelledby="region-heading region-trigger-label"
                disabled={areaBusy}
                onClick={toggleRegionMenu}
              >
                <span id="region-trigger-label">{summaryLabel}</span>
                <span className="region-trigger-caret" aria-hidden="true">
                  ▾
                </span>
              </button>
              {regionOpen ? (
                <div id="region-menu" className="region-menu" role="dialog" aria-label={t("Area")}>
                  <input
                    ref={regionSearch}
                    id="region-search"
                    type="search"
                    className="region-search"
                    placeholder={t("Search areas")}
                    aria-label={t("Search areas")}
                    value={regionQuery}
                    onChange={(event) => setRegionQuery(event.target.value)}
                  />
                  <div className="region-menu-list">
                    {filteredGroups.length ? (
                      filteredGroups.map(({ key: groupKey, keys }) => {
                        const allSelected = keys.every((key) => areas.includes(key));
                        const groupLabel = areaLabel(groupKey);
                        const headingId = `region-group-${groupKey}-heading`;
                        return (
                          <section
                            key={groupKey}
                            className="region-menu-group"
                            aria-labelledby={headingId}
                          >
                            <div className="region-menu-group-header">
                              <h4 id={headingId}>{groupLabel}</h4>
                              <button
                                type="button"
                                className="region-menu-group-action"
                                aria-label={
                                  allSelected
                                    ? t("Clear {group}", { group: groupLabel })
                                    : t("Select all {group}", { group: groupLabel })
                                }
                                disabled={areaBusy}
                                onClick={() => toggleGroup(keys)}
                              >
                                {allSelected ? t("Clear") : t("Select all")}
                              </button>
                            </div>
                            {keys.map((key) => {
                              const label = areaLabel(key);
                              const checked = areas.includes(key);
                              return (
                                <label
                                  key={key}
                                  className={"region-option" + (checked ? " selected" : "")}
                                >
                                  <input
                                    id={`region-option-${key}`}
                                    type="checkbox"
                                    checked={checked}
                                    disabled={areaBusy}
                                    onChange={() => toggleArea(key)}
                                  />
                                  <span className="region-option-name">{label}</span>
                                  <span className="region-option-code" aria-hidden="true">
                                    {key.toUpperCase()}
                                  </span>
                                </label>
                              );
                            })}
                          </section>
                        );
                      })
                    ) : (
                      <p className="note">{t("No matching areas")}</p>
                    )}
                  </div>
                  {areas.length ? (
                    <div className="region-menu-footer">
                      <button
                        type="button"
                        className="region-menu-clear"
                        disabled={areaBusy}
                        onClick={() => saveAreas([])}
                      >
                        {t("Clear areas")}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {selectedKeys.length ? (
                <div className="region-selected">
                  {selectedKeys.map((key) => {
                    const label = areaLabel(key);
                    return (
                      <span className="region-selected-chip" key={key}>
                        <span>{label}</span>
                        <button
                          type="button"
                          aria-label={t("Remove {area}", { area: label })}
                          title={t("Remove")}
                          disabled={areaBusy}
                          onClick={() => toggleArea(key)}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      </span>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="region-chips" role="group" aria-label={t("Area")}>
              {regionKeys.map((key) => {
                const active = areas.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={"region-chip" + (active ? " active" : "")}
                    aria-pressed={active}
                    disabled={areaBusy}
                    onClick={() => toggleArea(key)}
                  >
                    {areaLabel(key)}
                  </button>
                );
              })}
            </div>
          )}
          <p className="note">
            {t("No area selected means all areas. Unknown locations are kept when country matches.")}
          </p>
          {saveRegions.isError ? (
            <p className="note bad">{(saveRegions.error as Error).message || t("could not save regions")}</p>
          ) : null}
        </div>
      ) : null}
      <div className="region-remote">
        <label className="region-check">
          <input
            id="remote-abroad"
            type="checkbox"
            checked={remoteAbroad}
            disabled={busy}
            onChange={(event) => toggleRemoteAbroad(event.target.checked)}
          />
          <span>{t("Include remote roles outside my selected areas (same country only)")}</span>
        </label>
        {saveRemoteAbroad.isError ? (
          <p className="note bad">
            {(saveRemoteAbroad.error as Error).message || t("could not save remote preference")}
          </p>
        ) : null}
      </div>
    </div>
  );
}

