import { useEffect, useState } from "react";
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

  return (
    <aside className="run-progress" role="complementary" aria-live="polite">
      <h3>
        <span className="spinner" /> {title}
      </h3>
      <ol>
        {steps.map((text, index) => (
          <li key={text} className={index < current ? "done" : index === current ? "active" : ""}>
            {text}
          </li>
        ))}
      </ol>
      {detail ? <p className="note detail">{detail}</p> : null}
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
