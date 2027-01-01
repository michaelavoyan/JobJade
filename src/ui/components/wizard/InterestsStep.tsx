import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useBusy } from "../../hooks/useBusy.ts";
import { useInterestsSave } from "../../hooks/useProfileMutations.ts";
import { useQueuedSave } from "../../hooks/useQueuedSave.ts";
import { keys, profileWriteScopes } from "../../state/queries.ts";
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
  const locked = useBusy(profileWriteScopes.interests);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const { value: items, save: persist } = useQueuedSave({
    serverValue: state.data?.interests,
    initialValue: [],
    save: async (next) => (await save.mutateAsync(next)).interests,
  });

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
