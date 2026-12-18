/**
 * Crawlable routes. Pure data shared by the build, the Worker and the local
 * preview server so redirects and 404 handling agree everywhere.
 */
export const CANONICAL_ORIGIN = "https://jobjade.com";
export const APP_PATH = "/";

/** Static English pages. These are indexable and appear in sitemap.xml. */
export const INDEXABLE_PATHS = [
  "/guides/",
  "/guides/ai-job-search/",
  "/guides/private-job-search/",
  "/guides/cv-job-matching/",
] as const;

/**
 * Translated landing pages shipped as noindex drafts until a native speaker
 * reviews the copy. Flip them into INDEXABLE_PATHS (and set reviewed: true in
 * the page data) after review; the build then adds them to the sitemap and
 * reciprocal hreflang tags automatically.
 */
export const DRAFT_PATHS = ["/he/", "/ru/", "/ka/"] as const;

export const STATIC_ROUTE_PATHS: readonly string[] = [...INDEXABLE_PATHS, ...DRAFT_PATHS];

const STATIC_ROUTES = new Set(STATIC_ROUTE_PATHS);
const DRAFT_ROUTES = new Set<string>(DRAFT_PATHS);

/** Retired pages redirect to the app so old links and search results still land. */
const LEGACY_REDIRECTS: Record<string, string> = {
  "/how-it-works": "/",
  "/how-it-works/": "/",
  "/about": "/",
  "/about/": "/",
  "/privacy": "/",
  "/privacy/": "/",
  "/terms": "/",
  "/terms/": "/",
};

/** Trailing-slash and canonical-file redirects for static pages. */
export function staticPathRedirect(pathname: string): string | null {
  if (pathname === "/index.html") return "/";
  if (pathname === "/app" || pathname === "/app/" || pathname === "/app/index.html") return "/";
  if (pathname.startsWith("/app/")) {
    const stripped = pathname.slice("/app".length) || "/";
    return LEGACY_REDIRECTS[stripped] ?? stripped;
  }
  const legacy = LEGACY_REDIRECTS[pathname];
  if (legacy) return legacy;
  if (STATIC_ROUTES.has(pathname)) return null;
  if (pathname.endsWith("/")) return null;
  const dashed = `${pathname}/`;
  if (STATIC_ROUTES.has(dashed)) return dashed;
  return null;
}

export function isStaticRoute(pathname: string): boolean {
  return STATIC_ROUTES.has(pathname);
}

export function isDraftRoute(pathname: string): boolean {
  return DRAFT_ROUTES.has(pathname);
}

export function isAppPath(pathname: string): boolean {
  return pathname === "/";
}

export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** A path with a file extension is an asset request, never an app route. */
export function looksLikeAsset(pathname: string): boolean {
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  return last.includes(".");
}
