import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { useI18n } from "../i18n/index.ts";

/** Adds one company from a public careers-page URL through the shared API. */
export function AddCompanyForm({ disabled = false }: { disabled?: boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [validation, setValidation] = useState<"empty" | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => controllerRef.current?.abort(), []);
  const add = useMutation({
    mutationFn: (value: string) => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      return api.discoverCompany(value, undefined, controller.signal);
    },
    onSuccess: () => {
      setUrl("");
      void queryClient.invalidateQueries({ queryKey: keys.state });
    },
  });
  const busy = disabled || add.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const value = url.trim();
    if (!value) {
      setValidation("empty");
      return;
    }
    setValidation(null);
    add.mutate(value);
  };

  const errorText = validation === "empty"
    ? t("Enter a careers page URL.")
    : add.isError
      ? (add.error as Error).message || t("Could not add that company.")
      : null;
  const hasFeedback = Boolean(errorText || add.isSuccess);
  const describedBy = hasFeedback
    ? "add-company-hint add-company-feedback"
    : "add-company-hint";

  return (
    <form className="inline settings-import" onSubmit={submit}>
      <input
        type="url"
        aria-label={t("Company careers URL")}
        aria-describedby={describedBy}
        placeholder="https://…"
        value={url}
        disabled={busy}
        onChange={(event) => {
          setUrl(event.target.value);
          setValidation(null);
          add.reset();
        }}
      />
      <button type="submit" className="ghost" disabled={busy}>
        {add.isPending ? t("Adding…") : t("Add company")}
      </button>
      <span id="add-company-hint" className="note">
        {t("Add a Workday, Comeet, Greenhouse, Lever, Ashby or Workable careers page URL.")}
      </span>
      {errorText ? (
        <p id="add-company-feedback" className="note bad" role="alert">
          {errorText}
        </p>
      ) : null}
      {add.isSuccess ? (
        <div id="add-company-feedback" className="note" role="status">
          <p>
            {t("Added {company} ({source}).", {
              company: add.data.company.name,
              source: add.data.company.source,
            })}
          </p>
          {add.data.note ? <p>{add.data.note}</p> : null}
        </div>
      ) : null}
    </form>
  );
}
