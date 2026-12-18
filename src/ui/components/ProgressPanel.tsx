import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n/index.ts";

type Props = {
  open: boolean;
  title: string;
  steps: string[];
  note?: string;
  /** A live count that is not a log line, such as the company sweep. */
  detail?: string;
  foot?: string;
  /** How long a step is shown before the next one is highlighted. */
  intervalMs?: number;
  /** The real stage, when the caller can tell; overrides the timer. */
  activeStep?: number;
  /** A labelled stop, never a bare close: it ends the work, not the panel. */
  onStop?: () => void;
  /** Real progress when the engine can report done/total. */
  progress?: { label: string; done: number; total: number } | null;
  /** A short live list of names found during the sweep. */
  companies?: string[];
  /** An optional action, such as searching the companies found so far. */
  action?: ReactNode;
};

/**
 * Explains a long model-backed call stage by stage. It advances on a timer and
 * stops on the last step: it reports what the work is, and never claims it is
 * finished.
 */
export function ProgressPanel({
  open,
  title,
  steps,
  note,
  detail,
  foot,
  intervalMs = 4_000,
  activeStep,
  onStop,
  progress,
  companies,
  action,
}: Props) {
  const { t } = useI18n();
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (!open || activeStep !== undefined) return;
    setStep(0);
    const timer = setInterval(
      () => setStep((value) => Math.min(steps.length - 1, value + 1)),
      intervalMs,
    );
    return () => clearInterval(timer);
  }, [open, steps.length, intervalMs, activeStep]);

  if (!open) return null;
  const current = Math.min(steps.length - 1, Math.max(0, activeStep ?? step));
  const pct = progress
    ? Math.max(0, Math.min(100, Math.round((progress.done / progress.total) * 100)))
    : 0;

  return (
    <aside className="run-progress" role="complementary">
      <h3 aria-live="polite" aria-atomic="true">
        <span className="spinner" /> {title}
      </h3>
      <ol>
        {steps.map((text, index) => (
          <li key={text} className={index < current ? "done" : index === current ? "active" : ""}>
            {text}
          </li>
        ))}
      </ol>
      {progress ? (
        <div className="run-progress-meter">
          <div
            className="run-progress-bar"
            role="progressbar"
            aria-label={progress.label}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <span style={{ width: `${pct}%` }} />
          </div>
        </div>
      ) : null}
      {companies?.length ? (
        <p className="note run-companies">{t("Found so far: {companies}", { companies: companies.join(" · ") })}</p>
      ) : null}
      {detail ? <p className="note detail">{detail}</p> : null}
      {action ? <div className="run-progress-action">{action}</div> : null}
      {note ? <p className="note">{t("Working on: {note}", { note })}</p> : null}
      {foot ? <p className="note">{foot}</p> : null}
      {onStop ? (
        <button type="button" className="ghost stop" onClick={onStop}>
          {t("Stop")}
        </button>
      ) : null}
    </aside>
  );
}
