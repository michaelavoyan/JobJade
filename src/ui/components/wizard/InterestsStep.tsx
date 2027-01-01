import { useEffect, useRef, useState } from "react";
import { useIsMutating, useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useInterestsSave } from "../../hooks/useProfileMutations.ts";
import { keys } from "../../state/queries.ts";
import { useRunStore } from "../../state/run.ts";
import { useI18n } from "../../i18n/index.ts";
import { mergeInterests } from "../../../shared/profile.ts";

/** A comma-separated phrase becomes several tags: "a, b, c" -> three entries. */
function split(raw: string): string[] {
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function InterestsStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const save = useInterestsSave();
  const { t } = useI18n();
  const running = useRunStore((store) => store.status === "running");
  const otherProfileWrite =
    useIsMutating({
      mutationKey: ["profile"],
      predicate: (mutation) => mutation.options.mutationKey?.[1] !== "interests",
    }) > 0;
  const locked = running || otherProfileWrite;
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<string[]>(state.data?.interests ?? []);
  const [draft, setDraft] = useState("");
  const savedItems = useRef<string[]>(state.data?.interests ?? []);
  const pendingItems = useRef<string[] | null>(null);
  const savingItems = useRef(false);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const fromServer = state.data?.interests;
  useEffect(() => {
    if (!fromServer) return;
    if (savingItems.current || pendingItems.current !== null) return;
    savedItems.current = fromServer;
    setItems(fromServer);
  }, [fromServer]);

  // Chip edits happen faster than one save round-trip. Keep the field live and
  // send only the newest list once the previous write settles.
  const flush = async () => {
    if (savingItems.current) return;
    savingItems.current = true;
    while (pendingItems.current !== null) {
      const next = pendingItems.current;
      pendingItems.current = null;
      try {
        const response = await save.mutateAsync(next);
        savedItems.current = response.interests;
        if (pendingItems.current === null && mounted.current) setItems(response.interests);
      } catch {
        pendingItems.current = null;
        if (mounted.current) setItems(savedItems.current);
        break;
      }
    }
    savingItems.current = false;
  };

  const persist = (next: string[]) => {
    setItems(next);
    pendingItems.current = next;
    void flush();
  };

  const commit = (parts: string[]) => {
    if (!parts.length) return;
    const next = mergeInterests(items, parts);
    if (next.length !== items.length || next.some((item, index) => item !== items[index])) {
      persist(next);
    }
  };

  return (
    <div className="step">
      <h2>
        {t("Also open to")} <span className="opt">{t("optional")}</span>
      </h2>
      <div id="tokenField" className="tokenfield">
        {items.map((item) => (
          <span className="tag" key={item}>
            {item}
            <button
              type="button"
              title={t("Remove")}
              disabled={locked}
              onClick={() => {
                persist(items.filter((entry) => entry !== item));
                input.current?.focus();
              }}
            >
              ×
            </button>
          </span>
        ))}
        <input
          ref={input}
          id="interestInput"
          type="text"
          disabled={locked}
          placeholder={t("e.g. platform engineering, developer tooling")}
          value={draft}
          onChange={(event) => {
            const value = event.target.value;
            const comma = value.lastIndexOf(",");
            if (comma === -1) {
              setDraft(value);
              return;
            }
            // Committing on the comma makes it feel like an address field: the
            // text becomes a chip the moment it is unambiguous.
            setDraft(value.slice(comma + 1).trim());
            commit(split(value.slice(0, comma)));
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit(split(draft));
              setDraft("");
            }
            if (event.key === "Backspace" && !draft && items.length) {
              persist(items.slice(0, -1));
            }
          }}
          onBlur={() => {
            if (draft.trim()) {
              commit(split(draft));
              setDraft("");
            }
          }}
        />
      </div>
      {save.isError && (
        <p className="note bad">{(save.error as Error).message || t("could not save interests")}</p>
      )}
    </div>
  );
}
