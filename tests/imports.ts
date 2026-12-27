import { readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";

export type Token = { kind: "id" | "string" | "punct" | "other"; value: string; quoted?: boolean };

/** Small JS lexer sufficient for import/export/require syntax, skipping comments. */
export function tokensOf(text: string): Token[] {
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

export function rawImportsOf(path: string): string[] {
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

export function relativeImportsOf(path: string, base: string): string[] {
  return rawImportsOf(path)
    .filter((spec) => spec.startsWith("."))
    .map((spec) => relative(base, resolve(dirname(path), spec)).split("\\").join("/"));
}

/**
 * Feature directories may not import each other at all. Cross-feature reuse
 * requires deliberately changing this rule (and the guard) to add a public
 * entry; shared primitives and hooks live outside the feature folders.
 */
export function featureBoundaryViolations(path: string, componentsRoot: string): string[] {
  const rel = relative(componentsRoot, path).split("\\").join("/");
  const parts = rel.split("/");
  if (parts.length < 2) return [];
  const feature = parts[0];
  const featureDirs = new Set(
    readdirSync(componentsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name),
  );
  const violations: string[] = [];
  for (const spec of rawImportsOf(path)) {
    if (!spec.startsWith(".")) continue;
    const target = relative(componentsRoot, resolve(dirname(path), spec)).split("\\").join("/");
    if (target.startsWith("..")) continue;
    const targetFeature = target.split("/")[0];
    if (targetFeature !== feature && featureDirs.has(targetFeature)) {
      violations.push(`${rel} imports sibling feature ${target}`);
    }
  }
  return violations;
}
