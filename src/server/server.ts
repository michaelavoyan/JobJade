import { APP_ISOLATION_HEADERS, API_HEADERS, SECURITY_HEADERS } from "../shared/security-headers.ts";
import { MAX_CV_BYTES, MAX_IMPORT_BYTES } from "../shared/upload.ts";
import { apiRoute, type ApiRoute } from "../shared/api-routes.ts";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { configDir, env, fail, loadEnv, log, ROOT, setConfigDir } from "../engine/util.ts";
import { provider } from "../engine/score/llm.ts";
import { createNodeBackend } from "./api-adapter.ts";
import type { ApiBackend } from "../engine/api.ts";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

/** The page is built by Vite; the source is never served directly. */
const UI_ROOT = join(ROOT, "dist", "ui");

async function serveStatic(pathname: string, res: ServerResponse): Promise<boolean> {
  const name = pathname === "/" ? "index.html" : pathname.slice(1);
  if (name.includes("..") || name.includes("\\")) return false;

  const file = join(UI_ROOT, name);
  if (!resolve(file).startsWith(resolve(UI_ROOT) + sep)) return false;
  if (!existsSync(file)) return false;

  const body = await readFile(file);
  const asset = name.startsWith("assets/");
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    ...(name === "index.html" || asset ? APP_ISOLATION_HEADERS : {}),
    "content-type": CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": asset ? "public, max-age=31536000, immutable" : "no-store",
  });
  res.end(body);
  return true;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...API_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    // Results change on every run; a cached copy is always the wrong answer.
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) {
      // The rest of this body is still arriving. Discard it, or the next
      // request on this keep-alive connection starts mid-body and hangs.
      req.resume();
      throw Object.assign(new Error("body too large"), { status: 413 });
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  // A cross-site form can send `text/plain` without a preflight. Requiring JSON
  // means the browser has to ask permission first, and this server never grants
  // it. The same check keeps the API honest for anything else that calls it.
  const type = String(req.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/json")) {
    throw Object.assign(new Error("send application/json"), { status: 415 });
  }
  const raw = await readRawBody(req, 1_000_000);
  if (!raw.length) return {};
  return JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
}

export interface ServerOptions {
  port?: number;
  cfgDir?: string;
  runsDir?: string;
}

export function startServer(options: ServerOptions = {}) {
  const port = options.port ?? 7788;
  if (options.cfgDir) setConfigDir(options.cfgDir);

  if (!existsSync(join(UI_ROOT, "index.html"))) {
    throw new Error("dist/ui is missing. Run: npm run build:ui");
  }

  const backend: ApiBackend = createNodeBackend();

  /**
   * The page is served from this host. Anything else is another site in the
   * same browser, and it must not be able to start paid runs, rewrite the
   * profile or label postings on the user's behalf.
   *
   * The host is checked as well as the origin: a DNS name that resolves to
   * 127.0.0.1 would otherwise be able to present itself as same-origin.
   */
  function isSameOrigin(req: IncomingMessage): boolean {
    const host = String(req.headers.host ?? "");
    const hostname = host.split(":")[0];
    if (hostname !== "127.0.0.1" && hostname !== "localhost") return false;

    const site = req.headers["sec-fetch-site"];
    if (typeof site === "string" && site !== "same-origin" && site !== "none") return false;

    const origin = req.headers.origin;
    if (typeof origin === "string" && origin && origin !== `http://${host}`) return false;

    // No headers at all means curl or a script, not a browser page.
    return true;
  }

  async function runStream(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    res.writeHead(200, {
      ...API_HEADERS,
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.on("close", () => {
      if (!res.writableEnded) backend.cancel();
    });
    await backend.run(url.toString(), (event, data) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    });
    if (!res.writableEnded) res.end();
  }

  function exportDownload(res: ServerResponse): void {
    const bytes = backend.exportBundle();
    res.writeHead(200, {
      ...API_HEADERS,
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="jobjade-backup.zip"',
      "content-length": bytes.byteLength,
      "cache-control": "no-store",
    });
    res.end(Buffer.from(bytes));
  }

  async function handleRoute(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    route: ApiRoute,
  ): Promise<void> {
    if (route.kind === "stream") {
      await runStream(req, res, url);
      return;
    }
    if (route.kind === "download") {
      exportDownload(res);
      return;
    }
    if (route.kind === "raw") {
      if (route.path === "/api/cv") {
        const raw = await readRawBody(req, MAX_CV_BYTES);
        const result = await backend.uploadCv(
          url.searchParams.get("name") ?? "cv.pdf",
          new Uint8Array(raw),
        );
        json(res, result.status, result.body);
        return;
      }
      const raw = await readRawBody(req, MAX_IMPORT_BYTES);
      const result = await backend.importBundle(new Uint8Array(raw));
      json(res, result.status, result.body);
      return;
    }
    const body = route.kind === "json" ? await readJsonBody(req) : {};
    const result = await backend.request(`${url.pathname}${url.search}`, route.method, body);
    json(res, result.status, result.body);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;

    try {
      if (!isSameOrigin(req)) {
        json(res, 403, { error: "cross-origin request refused" });
        return;
      }

      if (await serveStatic(pathname, res)) return;

      const route = apiRoute(req.method ?? "GET", pathname);
      if (!route) {
        json(res, 404, { error: "not found" });
        return;
      }
      await handleRoute(req, res, url, route);
    } catch (err) {
      const status = (err as { status?: number }).status ?? 500;
      if (!res.headersSent) {
        // A request we refused to read cannot share a connection with the next.
        if (status === 413) res.setHeader("connection", "close");
        json(res, status, { error: (err as Error).message });
      } else {
        res.end();
      }
    }
  });

  server.on("close", () => {
    try {
      backend.db.close();
    } catch {
      // already closed by a reset
    }
  });

  // The default 5 s idle timeout is shorter than a browser's: a reused socket
  // can be closed mid-request and surface as ECONNRESET on the next fetch.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  server.listen(port, "127.0.0.1", () => {
    log(`JobJade UI  →  http://127.0.0.1:${port}`);
    log(`config dir   →  ${configDir()}`);
    if (!provider()) {
      log("note: no LLM key set — scoring and profile extraction will be unavailable");
    }
  });

  return server;
}

/** Only listen when executed directly, so tests can import this module. */
const invokedDirectly = process.argv[1]?.endsWith("server.ts");
if (invokedDirectly) {
  loadEnv();
  const argv = process.argv.slice(2);
  const cfgIndex = argv.findIndex((a) => a === "--config" || a === "-c");
  let cfgDir: string | undefined;
  if (cfgIndex >= 0) {
    cfgDir = argv[cfgIndex + 1];
    if (!cfgDir) fail("--config needs a directory");
    setConfigDir(cfgDir);
  }
  const portIndex = argv.findIndex((a) => a === "--port" || a === "-p");
  const port = portIndex >= 0 ? Number(argv[portIndex + 1]) : Number(env("PORT", "7788"));
  if (!Number.isFinite(port) || port < 1 || port > 65535) fail("--port must be a valid port");

  startServer({ port, cfgDir });
}
