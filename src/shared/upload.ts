/** Upload and archive bounds shared by the local server and browser worker. */
export const MAX_CV_BYTES = 12 * 1024 * 1024;
export const MAX_PROFILE_DOC_XML_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_BYTES = 64 * 1024 * 1024;
export const MAX_IMPORT_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;
export const MAX_ARCHIVE_ENTRIES = 200;

export interface SafeCvFilename {
  name: string;
  ext: ".pdf" | ".docx" | ".md" | ".markdown";
}

/** Strip paths/control characters and require an explicit supported CV extension. */
export function safeCvFilename(raw: unknown): SafeCvFilename | null {
  if (typeof raw !== "string") return null;
  const base = raw.split(/[\\/]/).pop() ?? "";
  const noControls = base.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!noControls) return null;
  const lower = noControls.toLowerCase();
  const ext = lower.endsWith(".markdown")
    ? ".markdown"
    : lower.endsWith(".docx")
      ? ".docx"
      : lower.endsWith(".pdf")
        ? ".pdf"
        : lower.endsWith(".md")
          ? ".md"
          : null;
  if (!ext) return null;
  const stem = noControls.slice(0, noControls.length - ext.length);
  const safeStem = stem.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120) || "cv";
  return { name: `${safeStem}${ext}`, ext };
}
