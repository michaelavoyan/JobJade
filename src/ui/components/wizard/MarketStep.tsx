import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useBusy } from "../../hooks/useBusy.ts";
import { useMarketChange } from "../../hooks/useProfileMutations.ts";
import { keys } from "../../state/queries.ts";
import { useI18n } from "../../i18n/index.ts";
import { useDebugStore } from "../../state/debug.ts";

function label(code: string): string {
  if (code === "il") return "Israel";
  if (code === "us") return "United States";
  return code.toUpperCase();
}

export function MarketStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: api.getState });
  const change = useMarketChange();
  const { t } = useI18n();
  const busy = useBusy();
  const debug = useDebugStore((store) => store.debug);

  const market = state.data?.market;
  const current = (market?.country ?? "").toLowerCase();
  const [value, setValue] = useState(current);
  useEffect(() => setValue(current), [current]);

  const note = change.isPending
    ? t("Switching…")
    : change.isError
      ? (change.error as Error).message || t("could not switch market")
      : market
        ? t("{currency} · salaries per {period}", { currency: market.currency, period: t(market.period) })
        : "";
  const marketLabel = (code: string) =>
    code === "il" ? t("Israel") : code === "us" ? t("United States") : label(code);
  const markets = (state.data?.markets ?? []).filter(
    (code) => code !== "us" || debug || code === current,
  );

  return (
    <div className="step">
      <h2>{t("Where")}</h2>
      <select
        id="market"
        aria-label={t("Country")}
        value={value}
        disabled={busy}
        onChange={(event) => {
          const next = event.target.value;
          setValue(next);
          change.mutate(next, { onError: () => setValue(current) });
        }}
      >
        {markets.map((code) => (
          <option key={code} value={code} disabled={code === "us" && !debug}>
            {marketLabel(code)}
          </option>
        ))}
      </select>
      <p id="marketStatus" className={"note" + (change.isError ? " bad" : "")}>
        {note}
      </p>
    </div>
  );
}
