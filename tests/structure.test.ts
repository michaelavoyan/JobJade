import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

function rawImportsOf(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const specs: string[] = [];
  const patterns = [
    /\b(?:import|export)\b[\s\S]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) specs.push(match[1]);
  }
  return [...new Set(specs)];
}
function importsOf(path: string): string[] {
  return rawImportsOf(path)
    .filter((spec) => spec.startsWith("."))
    .map((spec) => relative(SRC, resolve(join(path, ".."), spec)).split("\\").join("/"));
}

const sources = files(SRC).filter((p) => p.endsWith(".ts") && !p.endsWith(".test.ts"));
const pkg = (path: string): string => {
  const rel = relative(SRC, path);
  if (rel === "cli.ts") return "cli";
  return rel.split("/")[0];
};

test("the source is split into its packages plus the entry point", () => {
  const top = readdirSync(SRC).filter((entry) => statSync(join(SRC, entry)).isDirectory());
  assert.deepEqual(top.sort(), ["engine", "index", "server", "shared", "storage", "ui", "web", "worker"]);
  assert.ok(statSync(join(SRC, "cli.ts")).isFile(), "cli.ts sits at the root of src/");
});

test("the React page holds only browser files", () => {
  const ui = files(join(SRC, "ui"));
  for (const file of ui) {
    assert.match(
      file,
      /\.(html|css|js|jsx|ts|tsx)$/,
      `${relative(ROOT, file)} is not a browser file`,
    );
  }
  const names = ui.map((f) => relative(join(SRC, "ui"), f));
  assert.ok(names.includes("index.html"), "the page has an entry document");
  assert.ok(names.includes("main.tsx"), "the page has a React entry point");
  assert.ok(!names.includes("app.js"), "the page is built from source, not hand-written");
});

test("storage never imports behaviour", () => {
  const allowed = new Set(["engine/types.ts", "engine/util.ts", "storage/db.ts"]);
  for (const file of sources.filter((p) => pkg(p) === "storage")) {
    for (const spec of importsOf(file)) {
      assert.ok(
        allowed.has(spec),
        `${relative(ROOT, file)} imports ${spec}; storage may only use types and util`,
      );
    }
  }
});

test("engine never reaches the server or the page", () => {
  for (const file of sources.filter((p) => pkg(p) === "engine")) {
    for (const spec of importsOf(file)) {
      assert.ok(
        !spec.startsWith("server/") && !spec.startsWith("ui/"),
        `${relative(ROOT, file)} imports ${spec}`,
      );
    }
  }
});

test("the React page imports no server or engine code", () => {
  const ui = files(join(SRC, "ui")).filter((f) => /\.(ts|tsx)$/.test(f));
  for (const file of ui) {
    for (const spec of importsOf(file)) {
      assert.ok(
        spec.startsWith("ui/") || spec.startsWith("shared/"),
        `${relative(ROOT, file)} imports ${spec}; the page may only use shared types`,
      );
    }
  }
});

test("the web app may use the engine and storage, never the server", () => {
  const web = files(join(SRC, "web")).filter((file) => /\.(ts|tsx)$/.test(file));
  for (const file of web) {
    for (const spec of importsOf(file)) {
      assert.ok(
        !spec.startsWith("server/"),
        `${relative(ROOT, file)} imports ${spec}; the site has no server`,
      );
      assert.ok(
        /^(web|ui|shared|engine|storage|index|templates)\//.test(spec) ||
          spec.startsWith("../templates/"),
        `${relative(ROOT, file)} imports ${spec}; the site may use its own code and the engine`,
      );
    }
  }
});

test("package imports stay inside the allowed dependency graph", () => {
  const allowed: Record<string, Set<string>> = {
    shared: new Set(["shared"]),
    index: new Set(["index", "shared"]),
    engine: new Set(["engine", "storage", "index", "shared"]),
    // storage has an additional exact-file allowlist test above.
    storage: new Set(["engine", "storage"]),
    server: new Set(["server", "engine", "storage", "shared"]),
    worker: new Set(["worker", "shared"]),
    web: new Set(["web", "engine", "storage", "index", "ui", "shared", "templates"]),
    ui: new Set(["ui", "shared"]),
    cli: new Set(["cli", "engine", "storage", "shared"]),
  };
  const sourceFiles = files(SRC).filter(
    (path) => /\.(ts|tsx)$/.test(path) && !path.endsWith(".test.ts"),
  );
  for (const file of sourceFiles) {
    const from = pkg(file);
    const targets = allowed[from];
    if (!targets) continue;
    for (const spec of importsOf(file)) {
      const to = spec.startsWith("../templates/") ? "templates" : spec.split("/")[0];
      assert.ok(
        targets.has(to),
        `${relative(ROOT, file)} imports ${spec}; ${from}/ may not import ${to}/`,
      );
    }
  }
});

test("only the entry points import the server", () => {
  for (const file of sources) {
    if (pkg(file) === "cli" || pkg(file) === "server") continue;
    for (const spec of importsOf(file)) {
      assert.ok(!spec.startsWith("server/"), `${relative(ROOT, file)} imports ${spec}`);
    }
  }
});

test("import parsing covers side-effect, dynamic, require and single-quoted imports", () => {
  const worker = rawImportsOf(join(SRC, "web", "worker.ts"));
  assert.ok(worker.includes("./shims/process.ts"), "side-effect import is parsed");
  const extract = rawImportsOf(join(SRC, "engine", "profile", "extract.ts"));
  assert.ok(extract.includes("unpdf"), "dynamic import is parsed");
  const fixtureDir = join(ROOT, "tests", "fixtures");
  mkdirSync(fixtureDir, { recursive: true });
  const temp = join(fixtureDir, "import-syntax.tmp.ts");
  writeFileSync(
    temp,
    `import './side-effect.ts';\nimport x from './single.ts';\nconst y = import("./dynamic.ts");\nconst z = require("./required.ts");\n`,
  );
  try {
    assert.deepEqual(rawImportsOf(temp).sort(), [
      "./dynamic.ts",
      "./required.ts",
      "./side-effect.ts",
      "./single.ts",
    ]);
  } finally {
    rmSync(temp, { force: true });
  }
});

test("browser-safe shared and ui packages do not import Node-only builtins", () => {
  for (const pkgName of ["shared", "ui"]) {
    for (const file of files(join(SRC, pkgName)).filter((p) => /\.(ts|tsx)$/.test(p))) {
      for (const spec of rawImportsOf(file)) {
        assert.ok(
          spec.startsWith(".") || !spec.startsWith("node:") && !["fs", "path", "crypto", "os", "child_process", "http", "net", "tls", "worker_threads"].includes(spec),
          `${relative(ROOT, file)} imports Node-only module ${spec}`,
        );
      }
    }
  }
});

test("tests mirror the source packages", () => {
  const nodeTests = readdirSync(join(ROOT, "tests")).filter((f) => f.endsWith(".test.ts"));
  assert.ok(nodeTests.includes("api.test.ts"), "the api has its tests");
  assert.ok(nodeTests.includes("structure.test.ts"), "the rules are enforced");
  const pageTests = readdirSync(join(ROOT, "tests", "react")).filter((f) =>
    f.endsWith(".test.tsx"),
  );
  assert.ok(pageTests.length > 0, "the page has its tests");
});
