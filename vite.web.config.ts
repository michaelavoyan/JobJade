import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The local-first web build. The page runs the engine in a worker and keeps
 * every byte in the browser; there is no server.
 */
/**
 * The Worker answers /debug from DEBUG_UI and the caller's address. Locally
 * there is no Worker, so the dev and preview servers answer true: the page a
 * developer runs shows diagnostics, the deployed page does not.
 */
/**
 * SQLite's wasm and OPFS proxy URLs are emitted as new URL("/assets/...", import.meta.url).
 * If the module worker runs from a blob: URL, resolving an absolute path against
 * it throws "Invalid URL". Pin them to the page origin instead.
 */
function sqliteAssetUrls(): Plugin {
  return {
    name: "jobjade-sqlite-asset-urls",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const item of Object.values(bundle)) {
        if (item.type !== "chunk") continue;
        const next = item.code.replace(
          /new URL\((`\/assets\/sqlite3-[^`]+`|"\/assets\/sqlite3-[^"]+"|'\/assets\/sqlite3-[^']+'),\s*(?:``|""|'')?\s*\+\s*import\.meta\.url\)/g,
          "new URL($1, globalThis.location.origin)",
        );
        if (next !== item.code) item.code = next;
      }
    },
  };
}

function debugRoute(): Plugin {
  const install = (server: {
    middlewares: {
      use: (
        handler: (req: IncomingMessage, res: ServerResponse, next: () => void) => void,
      ) => void;
    };
  }) => {
    server.middlewares.use((req, res, next) => {
      if ((req.url ?? "").split("?")[0] !== "/debug") return next();
      res.setHeader("content-type", "application/json");
      // The docs screenshot must show what a visitor sees: SHOT_DEBUG=0.
      res.end(JSON.stringify({ debug: process.env.SHOT_DEBUG !== "0" }));
    });
  };
  return { name: "jobjade-debug", configureServer: install, configurePreviewServer: install };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  const raw = process.env.IS_SETTINGS_ON ?? env.IS_SETTINGS_ON;
  const value = raw?.toLowerCase();
  const analyticsOn = (process.env.ANALYTICS_ON ?? env.ANALYTICS_ON ?? "").trim().toLowerCase() === "true";
  const analyticsToken = (process.env.ANALYTICS_TOKEN ?? env.ANALYTICS_TOKEN ?? "").trim();
  if (value !== "true" && value !== "false") {
    throw new Error(
      "IS_SETTINGS_ON must be set to true or false. " +
        "Set it in .env locally or as a repository secret in CI.",
    );
  }

  return {
  root: "src/web",
  // The app is served at /; the static docs pages, robots, manifest and social
  // images are written to dist/web by scripts/build-seo.ts.
  base: "/",
  publicDir: false,
  plugins: [react(), debugRoute(), sqliteAssetUrls()],
  define: {
    __SETTINGS_ON__: JSON.stringify(value === "true"),
    __APP_VERSION__: JSON.stringify(pkg.version),
    __LLM_MODEL__: JSON.stringify((process.env.LLM_MODEL ?? env.LLM_MODEL ?? "").trim()),
    __SUPPORT_URL__: JSON.stringify(process.env.SUPPORT_URL ?? env.SUPPORT_URL ?? ""),
    __TIP_URL__: JSON.stringify(process.env.TIP_URL ?? env.TIP_URL ?? ""),
    __INDEX_PUBLIC_KEY__: JSON.stringify(process.env.INDEX_PUBLIC_KEY ?? env.INDEX_PUBLIC_KEY ?? ""),
    __ANALYTICS_ON__: JSON.stringify(analyticsOn),
    __ANALYTICS_TOKEN__: JSON.stringify(analyticsToken),
    __SENTRY_DSN__: JSON.stringify((process.env.SENTRY_DSN ?? env.SENTRY_DSN ?? "").trim()),
    __SENTRY_DSN_US__: JSON.stringify((process.env.SENTRY_DSN_US ?? env.SENTRY_DSN_US ?? "").trim()),
  },
  resolve: {
    alias: {
      "node:sqlite": resolve("src/web/shims/sqlite.ts"),
      "node:fs": resolve("src/web/shims/fs.ts"),
      "node:path": resolve("node_modules/path-browserify/index.js"),
      "node:crypto": resolve("src/web/shims/crypto.ts"),
      "node:os": resolve("src/web/shims/os.ts"),
      "node:url": resolve("src/web/shims/url.ts"),
      "node:child_process": resolve("src/web/shims/child_process.ts"),
    },
  },
  build: {
    outDir: "../../dist/web",
    emptyOutDir: true,
    // The local-first engine is inspectable at runtime, but production
    // bundles ship minified and never include source maps or source paths.
    minify: true,
    sourcemap: false,
    target: "es2022",
  },
  worker: { format: "es", plugins: () => [sqliteAssetUrls()] },
  optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] },
  server: {
    port: 5174,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  };
});
