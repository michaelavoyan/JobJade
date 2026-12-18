import { useState } from "react";
import { useI18n } from "../../i18n/index.ts";

/**
 * A static demonstration of a match card shown before a CV exists. It uses no
 * job data, no feedback mutation and no network; it only shows what the product
 * will produce once the visitor uploads a CV.
 */
export function SampleMatch() {
  const { t } = useI18n();
  const [choice, setChoice] = useState<"applied" | "skipped" | null>(null);

  return (
    <div className="sample-wrap">
      <article className="job band-high best sample-match">
        <div className="job-top">
          <div className="score">87%</div>
          <div>
            <div className="job-title">
              {t("Senior Engineering Manager")}{" "}
              <span className="best-tag sample-badge">{t("Sample match")}</span>
            </div>
            <div className="job-meta">
              {t("Jade Harbor")} · {t("Tel Aviv · Hybrid")}
            </div>
          </div>
        </div>
        <div className="reasons">
          {t("Matches your management level")} · {t("Platform and data background")} ·{" "}
          {t("Strong stack overlap")}
        </div>
        <div className="job-actions sample-actions">
          <button
            type="button"
            className={"ghost applied" + (choice === "applied" ? " sample-chosen" : "")}
            aria-pressed={choice === "applied"}
            onClick={() => setChoice((current) => (current === "applied" ? null : "applied"))}
          >
            {t("✓ Applied")}
          </button>
          <button
            type="button"
            className={"ghost skipped" + (choice === "skipped" ? " sample-chosen" : "")}
            aria-pressed={choice === "skipped"}
            onClick={() => setChoice((current) => (current === "skipped" ? null : "skipped"))}
          >
            {t("✕ Skip")}
          </button>
        </div>
        <p className="sample-note">
          {t("This is a sample. Upload your CV to see your own matches.")}
        </p>
        {choice ? (
          <p className="sample-feedback" aria-live="polite">
            {t("Sample: JobJade would learn from this choice.")}
          </p>
        ) : null}
      </article>
      <aside className="sample-filtered">
        <span className="sample-badge">{t("Filtered out before scoring")}</span>{" "}
        <span>
          {t("Head of Engineering")} · {t("Berlin · On-site")} — {t("Location outside your market")}
        </span>
      </aside>
    </div>
  );
}
