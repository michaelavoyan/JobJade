import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.ts";
import { useRunStream } from "../../hooks/useRunStream.ts";
import { keys } from "../../state/queries.ts";
import { useI18n } from "../../i18n/index.ts";

/**
 * What the market holds before a CV exists: real postings, collected and not
 * scored. The point is to show the value before asking for the upload.
 */
export function Preview() {
  // The signed index is imported and verified before the offer is shown.
  const shared = useQuery({
    queryKey: keys.shared,
    queryFn: api.syncCompanies,
  });
  const preview = useQuery({ queryKey: keys.preview, queryFn: api.getPreview });
  const { run, status } = useRunStream();
  const { t } = useI18n();
  const running = status === "running";
  const jobs = preview.data?.jobs ?? [];
  const postings = preview.data?.postings ?? 0;
  const available = (shared.data?.boards ?? 0) > 0;

  const load = () =>
    run("/api/run?action=preview", t("Reading the companies' open roles…"), (done) =>
      done.code === 0
        ? t("{count} open roles collected", { count: done.summary?.collected ?? 0 })
        : (done.error ?? t("could not read the company list")),
    );

  if (jobs.length) {
    return (
      <div className="preview">
        <p className="note">
          {t(postings === 1 ? "{count} open role collected. Add your CV to score them for you." : "{count} open roles collected. Add your CV to score them for you.", { count: postings.toLocaleString() })}
        </p>
        <ul className="preview-list">
          {jobs.map((job) => (
            <li key={job.id}>
              <a href={job.url} target="_blank" rel="noreferrer noopener">
                {job.title}
              </a>
              <span className="muted">
                {" · "}
                {job.company}
                {job.locations.length ? ` · ${job.locations[0]}` : ""}
                {job.remote ? ` · ${t("remote")}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  // No shared directory means nothing to preview; the CV is the only way in.
  if (!available) return null;

  return (
    <div className="preview">
      <p className="note">
        {t("The site already has a company list. Read their open roles before adding a CV — nothing is scored until you do.")}
      </p>
      <button type="button" className="ghost" disabled={running} onClick={load}>
        {running ? t("Reading…") : t("Preview open roles")}
      </button>
    </div>
  );
}
