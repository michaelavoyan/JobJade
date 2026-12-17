/**
 * Builds the static SEO site into dist/web after Vite has emitted the app to
 * dist/web/app. Run through `npm run build:web`; `--clean` removes the old
 * dist/web before Vite builds.
 */
import { createHash } from "node:crypto";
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

/** Match Vite's loadEnv for build-time flags used by the static pages. */
function envValue(name: string): string {
  const direct = process.env[name];
  if (direct !== undefined) return direct;
  try {
    const env = readFileSync(join(ROOT, ".env"), "utf8");
    const match = new RegExp(`^\\s*${name}\\s*=\\s*["']?([^"'\\r\\n#]+)`, "m").exec(env);
    return match?.[1] ?? "";
  } catch {
    return "";
  }
}

function ownerModeFromEnv(): boolean {
  return envValue("IS_SETTINGS_ON").trim().toLowerCase() === "false";
}

function analyticsTokenFromEnv(): string {
  if (envValue("ANALYTICS_ON").trim().toLowerCase() !== "true") return "";
  return envValue("ANALYTICS_TOKEN").trim();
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
const assetVersion = (file: string): string =>
  createHash("sha256").update(readFileSync(join(PUBLIC, file))).digest("hex").slice(0, 10);
const analyticsToken = analyticsTokenFromEnv();
const assets = {
  css: `/site.css?v=${assetVersion("site.css")}`,
  theme: `/theme.js?v=${assetVersion("theme.js")}`,
  ...(analyticsToken ? { analytics: analyticsToken } : {}),
};
const pages = seoPages({ ownerMode: ownerModeFromEnv(), lastModified });
for (const page of pages) {
  write(
    outputPathForPage(page.path),
    renderSeoPage({ ...page, indexable: page.indexable && page.reviewed }, assets),
  );
}
write("404.html", renderNotFoundPage(assets));
write("sitemap.xml", renderSitemap(pages, lastModified));

// Vite emits the app shell with the public /theme.js reference; version it
// with the same content hash so browsers do not keep an old theme script.
const appIndex = join(OUT, "index.html");
if (existsSync(appIndex)) {
  const html = readFileSync(appIndex, "utf8");
  const versioned = html.replace(/src="\/theme\.js(?:\?[^"]*)?"/g, `src="${assets.theme}"`);
  if (versioned !== html) writeFileSync(appIndex, versioned, "utf8");
}

const indexable = pages.filter((page) => page.indexable && page.reviewed);
const drafts = pages.filter((page) => !(page.indexable && page.reviewed));
console.log(
  `seo: wrote ${indexable.length} indexable pages and ${drafts.length} noindex drafts, sitemap.xml and 404.html into dist/web`,
);
