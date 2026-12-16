/**
 * Local production-like server for dist/web. Mirrors the Worker's static
 * routing: /app/ is the only app shell, static landing pages end in a slash,
 * unknown URLs return the real 404 page, and API routes are not the SPA.
 *
 * Run after `npm run build:web`: `node scripts/serve-web.ts --port 5174`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import {
  isApiPath,
  isAppPath,
  isDraftRoute,
  isStaticRoute,
  looksLikeAsset,
  staticPathRedirect,
} from "../src/shared/seo-routes.ts";

const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist", "web");
const PORT = Number(process.argv.includes("--port") ? process.argv[process.argv.indexOf("--port") + 1] : 5174);
const HOST = "127.0.0.1";

if (!existsSync(join(DIST, "index.html"))) {
  console.error("dist/web is missing. Run: npm run build:web");
  process.exit(1);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};
const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

function insideDist(path: string): boolean {
  return path === DIST || path.startsWith(`${DIST}${sep}`);
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body?: string | Buffer,
): void {
  res.writeHead(status, headers);
  if (req.method === "HEAD" || body === undefined) res.end();
  else res.end(body);
}

function redirect(req: IncomingMessage, res: ServerResponse, location: string): void {
  send(req, res, 301, { ...SECURITY, Location: location, "Cache-Control": "public, max-age=0, must-revalidate" });
}

function serveFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  status: number,
  extra: Record<string, string>,
): void {
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    ...SECURITY,
    ...extra,
    "Content-Type": type,
    "Content-Length": String(statSync(file).size),
  };
  if (!extra["Cache-Control"]) {
    const isHtml = extname(file).toLowerCase() === ".html";
    headers["Cache-Control"] = isHtml ? "public, max-age=0, must-revalidate" : "public, max-age=3600";
  }
  send(req, res, status, headers, req.method === "HEAD" ? undefined : readFileSync(file));
}

function notFound(req: IncomingMessage, res: ServerResponse): void {
  serveFile(req, res, join(DIST, "404.html"), 404, {
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "public, max-age=0, must-revalidate",
  });
}

function appResponse(req: IncomingMessage, res: ServerResponse, pathname: string): void {
  const appRoot = join(DIST, "app");
  const candidate = resolve(join(DIST, pathname.replace(/^\/app\/?/, "/app/")));
  if (insideDist(candidate) && existsSync(candidate) && statSync(candidate).isFile()) {
    const hashed = pathname.startsWith("/app/assets/");
    serveFile(req, res, candidate, 200, {
      ...ISOLATION,
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate",
    });
    return;
  }
  if (looksLikeAsset(pathname)) {
    send(req, res, 404, {
      ...SECURITY,
      ...ISOLATION,
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Type": "text/plain; charset=utf-8",
    }, "Not found");
    return;
  }
  serveFile(req, res, join(appRoot, "index.html"), 200, {
    ...ISOLATION,
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "public, max-age=0, must-revalidate",
  });
}

const server = createServer((req, res) => {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    send(req, res, 405, { ...SECURITY, Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" }, "Method not allowed");
    return;
  }

  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === "/debug") {
    send(req, res, 200, {
      ...SECURITY,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    }, JSON.stringify({ debug: process.env.SHOT_DEBUG !== "0" }));
    return;
  }

  if (isApiPath(pathname)) {
    send(req, res, 404, {
      ...SECURITY,
      "Content-Type": "application/json; charset=utf-8",
      "X-Robots-Tag": "noindex",
      "Cache-Control": "no-store",
    }, JSON.stringify({ error: "not found" }));
    return;
  }

  const redirectPath = staticPathRedirect(pathname);
  if (redirectPath) {
    redirect(req, res, `${redirectPath}${url.search}`);
    return;
  }

  if (isAppPath(pathname)) {
    appResponse(req, res, pathname);
    return;
  }

  const target = resolve(join(DIST, pathname));
  if (!insideDist(target)) {
    notFound(req, res);
    return;
  }

  let file = target;
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (isStaticRoute(pathname)) file = join(DIST, pathname, "index.html");
  if (!existsSync(file) || !statSync(file).isFile()) {
    notFound(req, res);
    return;
  }
  const versioned = url.searchParams.has("v");
  const immutable = versioned || pathname.startsWith("/app/assets/");
  const cache = immutable
    ? "public, max-age=31536000, immutable"
    : pathname === "/site.css" || pathname === "/theme.js"
      ? "public, max-age=0, must-revalidate"
      : "public, max-age=3600";
  serveFile(req, res, file, 200, {
    "Cache-Control": cache,
    ...(isDraftRoute(pathname) ? { "X-Robots-Tag": "noindex, nofollow" } : {}),
  });
});

server.listen(PORT, HOST, () => {
  console.log(`web: serving dist/web at http://${HOST}:${PORT}/app/`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
