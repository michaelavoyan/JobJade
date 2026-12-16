import { useI18n } from "../i18n/index.ts";

/** A single shimmering placeholder bar. */
export function LoadingBar({
  width = "100%",
  height = 10,
  className = "",
}: {
  width?: number | string;
  height?: number;
  className?: string;
}) {
  return (
    <span
      className={`loading-bar${className ? ` ${className}` : ""}`}
      style={{ width, height }}
      aria-hidden="true"
    />
  );
}

/**
 * The wizard before its data reads back: the same steps and control shapes as
 * the loaded form, so no empty template flashes and the layout barely moves.
 */
export function WizardLoading() {
  const { t } = useI18n();
  return (
    <section className="wizard wizard-loading" aria-busy="true" aria-label={t("Loading…")}>
      <div className="step">
        <h2 aria-hidden="true">
          <LoadingBar width={72} height={12} />
        </h2>
        <div className="skeleton-drop" aria-hidden="true">
          <LoadingBar width={190} height={12} />
          <LoadingBar width={110} height={9} />
        </div>
      </div>
      {[64, 56, 104].map((width, index) => (
        <div className="step skeleton-step" key={index} aria-hidden="true">
          <h2>
            <LoadingBar width={width} height={12} />
          </h2>
          <LoadingBar width="100%" height={38} className="skeleton-control" />
        </div>
      ))}
      <div className="step skeleton-step" aria-hidden="true">
        <h2>
          <LoadingBar width={40} height={12} />
        </h2>
        <LoadingBar width="100%" height={42} className="skeleton-control" />
        <LoadingBar width={210} height={9} />
      </div>
    </section>
  );
}

/** Placeholder cards while the results query is still reading. */
export function JobSkeletonCards({ count = 4 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <div className="job skeleton-job" key={index} aria-hidden="true">
          <div className="job-top">
            <LoadingBar width={42} height={24} />
            <LoadingBar width={index % 2 ? "46%" : "58%"} height={14} />
          </div>
          <div className="job-meta">
            <LoadingBar width="36%" height={9} />
          </div>
          <div className="skeleton-bars">
            <LoadingBar width="92%" height={10} />
            <LoadingBar width="70%" height={10} />
          </div>
          <div className="job-actions">
            <LoadingBar width={70} height={26} />
            <LoadingBar width={70} height={26} />
            <LoadingBar width={70} height={26} />
          </div>
        </div>
      ))}
    </>
  );
}

/** Results widget while the initial state has not arrived yet. */
export function ResultsLoading() {
  const { t } = useI18n();
  return (
    <section className="results results-loading" aria-busy="true" aria-label={t("Loading…")}>
      <div className="results-top">
        <div className="results-head">
          <h2>{t("Matches")}</h2>
        </div>
        <div className="controls" aria-hidden="true">
          <LoadingBar width="100%" height={36} className="skeleton-control skeleton-search" />
          <LoadingBar width={96} height={36} className="skeleton-control" />
          <LoadingBar width={96} height={36} className="skeleton-control" />
        </div>
        <p className="note" id="resultsHint" aria-hidden="true">
          <LoadingBar width={220} height={9} />
        </p>
      </div>
      <div id="jobs" aria-hidden="true">
        <JobSkeletonCards />
      </div>
    </section>
  );
}
