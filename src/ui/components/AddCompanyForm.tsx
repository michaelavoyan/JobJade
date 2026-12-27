import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client.ts";
import { keys } from "../state/queries.ts";
import { useI18n } from "../i18n/index.ts";

/** Adds one company from a public careers-page URL through the shared API. */
export function AddCompanyForm() {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const add = useMutation({
    mutationFn: (value: string) => api.discoverCompany(value),
    onMutate: () => setFeedback(null),
    onSuccess: (result) => {
      setUrl("");
      setFeedback({
        ok: true,
        text: t("Added {company} ({source}).", {
          company: result.company.name,
          source: result.company.source,
        }),
      });
      void queryClient.invalidateQueries({ queryKey: keys.state });
    },
    onError: (reason) =>
      setFeedback({
        ok: false,
        text: (reason as Error).message || t("Could not add that company."),
      }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = url.trim();
    if (!value) {
      setFeedback({ ok: false, text: t("Enter a careers page URL.") });
      return;
    }
    add.mutate(value);
  };

  return (
    <form className="inline settings-import" onSubmit={submit}>
      <input
        type="text"
        inputMode="url"
        aria-label={t("Company careers URL")}
        placeholder="https://…"
        value={url}
        disabled={add.isPending}
        onChange={(event) => setUrl(event.target.value)}
      />
      <button type="submit" className="ghost" disabled={add.isPending}>
        {add.isPending ? t("Adding…") : t("Add company")}
      </button>
      <span className="note">
        {t("Add a Workday, Comeet, Greenhouse, Lever, Ashby or Workable careers page URL.")}
      </span>
      {feedback ? (
        <p
          className={feedback.ok ? "note" : "note bad"}
          role={feedback.ok ? "status" : "alert"}
        >
          {feedback.text}
        </p>
      ) : null}
    </form>
  );
}
