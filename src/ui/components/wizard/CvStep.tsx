import { CV_ACCEPT } from "../../../shared/upload.ts";
import { useState, type DragEvent, type ChangeEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useBusy } from "../../hooks/useBusy.ts";
import { useCvUpload } from "../../hooks/useProfileMutations.ts";
import { usePrivacyStore } from "../../state/privacy.ts";
import { keys } from "../../state/queries.ts";
import { useDebugStore } from "../../state/debug.ts";
import { ProgressPanel } from "../ProgressPanel.tsx";
import { useI18n } from "../../i18n/index.ts";
import { trackEvent } from "../../analytics.ts";

const ACCEPT = CV_ACCEPT;

/** One model call, so the panel ends when the profile is saved. */
const CV_STEPS = ["Understanding your experience", "Saving your profile"];

export function CvStep() {
  const state = useQuery({ queryKey: keys.state, queryFn: ({ signal }) => api.getState(signal) });
  const { mutation: upload, cancel } = useCvUpload();
  const busy = useBusy();
  const openPrivacy = usePrivacyStore((store) => store.open);
  const [over, setOver] = useState(false);
  const debug = useDebugStore((store) => store.debug);
  const { t } = useI18n();

  const profile = state.data?.profile;
  const name = profile?.name?.trim();
  const dropTitle = upload.isPending
    ? t("Analyzing your CV…")
    : profile
      ? (profile.cvFile ?? t("CV loaded"))
      : t("Drop your CV here, or click to choose");

  // A run or another profile write is in flight: the file input is disabled,
  // and a drop must be ignored too, or the server answers "a run is in progress".
  const locked = busy && !upload.isPending;

  const send = (file: File | undefined) => {
    if (!file || busy) return;
    trackEvent("cv_upload_started");
    upload.mutate(file, {
      onSuccess: () => trackEvent("cv_upload_succeeded"),
      onError: (error) =>
        trackEvent("cv_upload_failed", {
          result: (error as Error).name === "AbortError" ? "cancelled" : "error",
        }),
    });
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (locked) return;
    send(event.dataTransfer.files[0]);
  };

  const onChoose = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Let the same file be chosen again after a failed read.
    event.target.value = "";
    send(file);
  };

  let status: ReactNode = null;
  if (upload.isPending) {
    status = (
      <>
        <span className="spinner" /> <span className="note-text">{upload.variables?.name}</span>
      </>
    );
  } else if (upload.isError) {
    status =
      (upload.error as Error).name === "AbortError"
        ? t("Stopped. Your previous CV and plan are unchanged.")
        : (upload.error as Error).message || t("could not read that file");
  } else if (upload.data) {
    status = t("CV analyzed · {years} years, {mgmt} in management", { years: upload.data.profile.years, mgmt: upload.data.profile.managementYears });
  } else if (profile) {
    status = t("{years} years experience · {mgmt} in management · {stack} technologies", { years: profile.years, mgmt: profile.managementYears, stack: profile.stack });
  }

  return (
    <div className="step">
      <h2>{name ? t("Welcome, {name}!", { name }) : t("Add your CV to begin")}</h2>
      <label
        id="drop"
        className={`drop${profile ? " done" : ""}${over ? " over" : ""}${
          upload.isPending ? " busy" : locked ? " locked" : ""
        }`}
        htmlFor="cv"
        aria-disabled={locked}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!locked) setOver(true);
        }}
        onDragOver={(event) => {
          event.preventDefault();
          if (!locked) setOver(true);
        }}
        onDragLeave={(event) => {
          event.preventDefault();
          setOver(false);
        }}
        onDrop={onDrop}
      >
        <input
          id="cv"
          type="file"
          accept={ACCEPT}
          disabled={busy}
          onChange={onChoose}
        />
        <strong id="dropTitle">{dropTitle}</strong>
        <span className="muted">{t("PDF, DOCX or Markdown")}</span>
      </label>
      {upload.isError ? (
        <p id="cvStatus" className="note bad">
          {status}
        </p>
      ) : debug ? (
        <p id="cvStatus" className="note">
          {status}
        </p>
      ) : upload.data ? (
        <p id="cvStatus" className="note">
          {t("CV ready")}
        </p>
      ) : null}
      <ProgressPanel
        open={upload.isPending}
        title={t("AI is analyzing your CV")}
        steps={CV_STEPS.map((step) => t(step))}
        note={upload.variables?.name}
        foot={t("You can stop at any time; your current CV stays in place.")}
        intervalMs={9_000}
        onStop={cancel}
      />
      <p className="note privacy-note">
        {t("Your CV stays in this browser. Reading it sends the text to the model provider.")}{" "}
        <button type="button" className="text-button" onClick={openPrivacy}>
          {t("Privacy")}
        </button>
      </p>
    </div>
  );
}
