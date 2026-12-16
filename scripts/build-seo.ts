/**
 * Builds the static SEO site into dist/web after Vite has emitted the app to
 * dist/web/app. Run through `npm run build:web`; `--clean` removes the old
 * dist/web before Vite builds.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  outputPathForPage,
  renderNotFoundPage,
  renderSeoPage,
  renderSitemap,
  seoPages,
} from "../src/shared/seo-pages.ts";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "dist", "web");
const PUBLIC = join(ROOT, "src", "web", "public");

/** Match Vite's loadEnv for the one build-time flag the legal page needs. */
function ownerModeFromEnv(): boolean {
  let raw = process.env.IS_SETTINGS_ON;
  if (!raw) {
    try {
      const env = readFileSync(join(ROOT, ".env"), "utf8");
      const match = /^\s*IS_SETTINGS_ON\s*=\s*["']?([^"'\r\n#]+)/m.exec(env);
      raw = match?.[1];
    } catch {
      /* no .env: default to per-user mode */
    }
  }
  return raw?.trim().toLowerCase() === "false";
}

function write(relative: string, content: string): void {
  const target = join(OUT, relative);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content, "utf8");
}

if (process.argv.includes("--clean")) {
  rmSync(OUT, { recursive: true, force: true });
  console.log("seo: removed dist/web");
  process.exit(0);
}

mkdirSync(OUT, { recursive: true });
if (existsSync(PUBLIC)) cpSync(PUBLIC, OUT, { recursive: true });

const lastModified = new Date().toISOString().slice(0, 10);
const pages = seoPages({ ownerMode: ownerModeFromEnv(), lastModified });
for (const page of pages) {
  write(outputPathForPage(page.path), renderSeoPage({ ...page, indexable: page.indexable && page.reviewed }));
}
write("404.html", renderNotFoundPage());
write("sitemap.xml", renderSitemap(pages, lastModified));

const indexable = pages.filter((page) => page.indexable && page.reviewed);
const drafts = pages.filter((page) => !(page.indexable && page.reviewed));
console.log(
  `seo: wrote ${indexable.length} indexable pages and ${drafts.length} noindex drafts, sitemap.xml and 404.html into dist/web`,
);
