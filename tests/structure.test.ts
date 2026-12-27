import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const SRC = join(ROOT, "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

type Token = { kind: "id" | "string" | "punct" | "other"; value: string; quoted?: boolean };

/** Small JS lexer sufficient for import/export/require syntax, skipping comments. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      let value = "";
      let dynamic = false;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === "\\") {
          value += text[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (quote === "`" && text[i] === "$" && text[i + 1] === "{") {
          dynamic = true;
          let depth = 1;
          i += 2;
          while (i < text.length && depth > 0) {
            if (text[i] === "{") depth += 1;
            else if (text[i] === "}") depth -= 1;
            i += 1;
          }
          continue;
        }
        value += text[i];
        i += 1;
      }
      i += 1;
      tokens.push({ kind: dynamic ? "other" : "string", value, quoted: true });
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let value = ch;
      i += 1;
      while (i < text.length && /[A-Za-z0-9_$]/.test(text[i])) {
        value += text[i];
        i += 1;
      }
      tokens.push({ kind: "id", value });
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let value = ch;
      i += 1;
      while (i < text.length && /[0-9._]/.test(text[i])) {
        value += text[i];
        i += 1;
      }
      tokens.push({ kind: "other", value });
      continue;
    }
    tokens.push({ kind: "punct", value: ch });
    i += 1;
  }
  return tokens;
}

function rawImportsOf(path: string): string[] {
  const tokens = tokensOf(readFileSync(path, "utf8"));
  const specs: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.kind !== "id") continue;
    const next = tokens[i + 1];
    if (token.value === "import") {
      if (next?.kind === "string") {
        specs.push(next.value);
        continue;
      }
      if (next?.kind === "punct" && next.value === "(") {
        const arg = tokens[i + 2];
        if (arg?.kind === "string") specs.push(arg.value);
        continue;
      }
      if (next?.kind === "punct" && next.value === ".") continue;
      for (let j = i + 1; j < tokens.length; j++) {
        const current = tokens[j];
        if (current.kind === "punct" && current.value === ";") break;
        if (current.kind === "id" && current.value === "from" && tokens[j + 1]?.kind === "string") {
          specs.push(tokens[j + 1].value);
          break;
        }
      }
      continue;
    }
    if (token.value === "export") {
      for (let j = i + 1; j < tokens.length; j++) {
        const current = tokens[j];
        if (current.kind === "punct" && current.value === ";") break;
        if (current.kind === "id" && current.value === "from" && tokens[j + 1]?.kind === "string") {
          specs.push(tokens[j + 1].value);
          break;
        }
      }
      continue;
    }
    if (
      token.value === "require" &&
      next?.kind === "punct" &&
      next.value === "(" &&
      tokens[i + 2]?.kind === "string"
    ) {
      specs.push(tokens[i + 2].value);
    }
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

const SQL_STATEMENT =
  /\b(?:SELECT\b[\s\S]{0,200}?\bFROM\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|UPDATE\s+\w+\s+SET\b|DELETE\s+FROM\b|CREATE\s+(?:TABLE|INDEX|UNIQUE\s+INDEX)\b|ALTER\s+TABLE\b|DROP\s+TABLE\b|VACUUM\s+INTO\b|PRAGMA\s+\w+|BEGIN;|COMMIT;|ROLLBACK;)/i;

function sqlViolations(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const violations: string[] = [];
  if (rawImportsOf(path).some((spec) => spec === "node:sqlite" || spec === "sqlite")) {
    violations.push("sqlite import");
  }
  if (/\.prepare\s*\(/.test(text)) violations.push("prepare");
  const regexVars = new Set(
    [...text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*\/(?![/*])/g)].map(
      (match) => match[1],
    ),
  );
  for (const match of text.matchAll(/([A-Za-z_$][\w$]*)\s*\??\.\s*exec\s*\(/g)) {
    const receiver = match[1];
    if (regexVars.has(receiver)) continue;
    if (text[match.index - 1] === "/") continue;
    violations.push("exec");
    break;
  }
  if (/\.\s*exec\s*\(\s*[`"']/.test(text)) violations.push("exec with literal");
  const quoted = tokensOf(text)
    .filter((token) => token.quoted)
    .map((token) => token.value)
    .join("\n");
  if (SQL_STATEMENT.test(quoted)) violations.push("raw SQL statement");
  return violations;
}

test("SQL is confined to storage/db.ts and documented exceptions", () => {
  const allowed = new Set([
    "storage/db.ts",
    "engine/aggregation/catalog.ts",
    "web/shims/sqlite.ts",
  ]);
  for (const file of allowed) {
    assert.ok(statSync(join(SRC, file)).isFile(), `${file} is a documented SQL exception`);
  }
  for (const file of files(SRC)) {
    if (!/\.(ts|tsx)$/.test(file) || /\.test\.(ts|tsx)$/.test(file)) continue;
    const rel = relative(SRC, file).split("\\").join("/");
    if (allowed.has(rel)) continue;
    assert.deepEqual(sqlViolations(file), [], `${rel} executes SQL outside storage/db.ts`);
  }
});

test("SQL confinement rejects fixture bypasses", () => {
  const dir = mkdtempSync(join(tmpdir(), "jobjade-sql-fixture-"));
  const cases: [string, string][] = [
    ["prepare", `const stmt = connection.prepare("SELECT * FROM decisions");`],
    ["aliased exec", `const conn = db; conn.exec("DELETE FROM jobs");`],
    ["exec variable", `const runner = db; runner.exec(sql);`],
    ["exec literal receiver", `runner.exec("DELETE FROM jobs");`],
    ["raw SQL helper", `runSql("DELETE FROM jobs");`],
    ["raw SQL template", "runSql(`INSERT INTO jobs (id) VALUES (?)`);"],
    ["node sqlite", `import { DatabaseSync } from "node:sqlite";\nexport const x = DatabaseSync;`],
  ];
  try {
    cases.forEach(([name, source], index) => {
      const file = join(dir, `case-${index}.tsx`);
      writeFileSync(file, source);
      assert.ok(sqlViolations(file).length > 0, `fixture ${name} must be rejected`);
    });
    const clean = join(dir, "clean.tsx");
    writeFileSync(clean, `export const selectAll = "Select all items";\n// DELETE FROM jobs is only a comment`);
    assert.deepEqual(sqlViolations(clean), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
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

test("import parsing covers all static forms and ignores comments/strings", () => {
  const worker = rawImportsOf(join(SRC, "web", "worker.ts"));
  assert.ok(worker.includes("./shims/process.ts"), "side-effect import is parsed");
  const extract = rawImportsOf(join(SRC, "engine", "profile", "extract.ts"));
  assert.ok(extract.includes("unpdf"), "dynamic import is parsed");
  const fixtureDir = mkdtempSync(join(tmpdir(), "jobjade-import-syntax-"));
  const temp = join(fixtureDir, "syntax.ts");
  writeFileSync(
    temp,
    [
      "import './side-effect.ts';",
      "import x from './single.ts';",
      'import { y } from "./double.ts";',
      "import type { T } from './type-only.ts';",
      "export { z } from './exported.ts';",
      "const one = await import('./dynamic.ts', { with: { type: 'json' } });",
      "const two = await import(/* chunk */ './dynamic-comment.ts');",
      "const three = await import(`./template.ts`);",
      "const four = require('./required.ts');",
      '// import { secret } from "./commented.ts";',
      '/* export * from "./block-comment.ts"; */',
      "export const msg = 'copied from \"./secret/thing\"';",
      'const text = "import x from \'./inside-string.ts\'";',
    ].join("\n"),
  );
  try {
    assert.deepEqual(rawImportsOf(temp).sort(), [
      "./double.ts",
      "./dynamic-comment.ts",
      "./dynamic.ts",
      "./exported.ts",
      "./required.ts",
      "./side-effect.ts",
      "./single.ts",
      "./template.ts",
      "./type-only.ts",
    ]);
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test("browser-safe shared and ui packages do not import Node builtins", () => {
  for (const pkgName of ["shared", "ui"]) {
    const pkgFiles = files(join(SRC, pkgName)).filter(
      (p) => /\.(ts|tsx)$/.test(p) && !p.endsWith(".test.ts") && !p.endsWith(".test.tsx"),
    );
    for (const file of pkgFiles) {
      for (const spec of rawImportsOf(file)) {
        assert.ok(
          spec.startsWith(".") || !isBuiltin(spec),
          `${relative(ROOT, file)} imports Node-only module ${spec}`,
        );
      }
    }
  }
  assert.equal(isBuiltin("fs/promises"), true);
  assert.equal(isBuiltin("buffer"), true);
  assert.equal(isBuiltin("events"), true);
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
