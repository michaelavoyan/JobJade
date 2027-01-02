/**
 * Crawlable routes. Pure data shared by the build, the Worker and the local
 * preview server so redirects and 404 handling agree everywhere.
 */
export const CANONICAL_ORIGIN = "https://jobjade.com";
export const APP_PATH = "/";

/** Static pages that are indexable and appear in sitemap.xml. */
export const INDEXABLE_PATHS = [
  "/en/",
  "/guides/",
  "/guides/ai-job-search/",
  "/guides/private-job-search/",
  "/guides/cv-job-matching/",
  "/guides/job-search-without-uploading-cv/",
  "/guides/ats-job-search/",
  "/he/",
  "/ru/",
  "/ka/",
] as const;

/**
 * Unreviewed translated pages stay noindex and outside the sitemap until a
 * reviewer approves them. No drafts remain; reviewed translations live in
 * INDEXABLE_PATHS with reviewed: true on the page data.
 */
export const DRAFT_PATHS = [] as const;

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
    if (
      !stripped.startsWith("/") ||
      stripped.startsWith("//") ||
      stripped.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(stripped)
    ) {
      return "/";
    }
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
