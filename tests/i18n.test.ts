import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { he } from "../src/ui/i18n/he.ts";
import { ru } from "../src/ui/i18n/ru.ts";
import { ka } from "../src/ui/i18n/ka.ts";
import { parseEnv } from "../src/shared/env.ts";
import {
  PRIVACY_OWNER_PARAGRAPH,
  PRIVACY_PARAGRAPHS,
  TERMS_PARAGRAPHS,
} from "../src/shared/legal.ts";

const ROOT = resolve(import.meta.dirname, "..");
const DICTIONARIES = [["Hebrew", he], ["Russian", ru], ["Georgian", ka]] as const;

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "i18n") files.push(...sourceFiles(path));
    } else if (path.endsWith(".ts") || path.endsWith(".tsx")) {
      files.push(path);
    }
  }
  return files;
}

function decodeLiteral(raw: string): string | null {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return null;
  }
}

test("Hebrew, Russian and Georgian dictionaries cover the same keys with placeholders intact", () => {
  assert.deepEqual(Object.keys(he), Object.keys(ru));
  assert.deepEqual(Object.keys(he), Object.keys(ka));
  for (const [lang, dictionary] of [["Hebrew", he], ["Russian", ru], ["Georgian", ka]] as const) {
    for (const [key, value] of Object.entries(dictionary)) {
      assert.ok(value.trim(), `empty ${lang} translation for ${key}`);
      for (const placeholder of key.match(/\{\w+\}/g) ?? []) {
        assert.ok(value.includes(placeholder), `${lang} ${key} lost ${placeholder}`);
      }
      const extra = (value.match(/\{\w+\}/g) ?? []).filter((p) => !key.includes(p));
      assert.deepEqual(extra, [], `${lang} ${key} has extra placeholders`);
    }
  }
});

test("UI status and pre-CV hint copy is translated in every supported language", () => {
  const hint = "Add your CV to start searching. Filters unlock once jobs are found — title, company, fit score and why it fits.";
  for (const [lang, dictionary] of [["Hebrew", he], ["Russian", ru], ["Georgian", ka]] as const) {
    for (const key of ["Saving…", hint]) {
      assert.ok(dictionary[key], `${lang} is missing ${key}`);
      assert.notEqual(dictionary[key], key, `${lang} left ${key} in English`);
    }
  }
});

test("known literal mistranslations stay fixed", () => {
  const regressions: [Record<string, string>, string, string][] = [
    [he, "Matches", "גפרורים"],
    [ru, "Matches", "Матчи"],
    [ru, "Applied", "Прикладной"],
    [ru, "applied", "прикладной"],
    [ru, "Building…", "Здание…"],
    [ru, "Dismiss", "Уволить"],
    [ru, "Done. Your matches are on the right.", "Сделанный. Ваши совпадения справа."],
    [ru, "Greenhouse", "Теплица"],
    [ru, "HiBob", "Привет Боб"],
    [ru, "Lever", "Рычаг"],
    [ru, "Workday", "Рабочий день"],
    [ru, "Workable", "Работоспособный"],
    [ru, "Remote OK", "Удаленный ОК"],
    [ru, "min fit", "минимальная посадка"],
    [ru, "starting", "начиная"],
    [ru, "Stopped.", "Остановился."],
    [he, "Model", "דגם"],
    [he, "Building…", "בניין…"],
    [he, "Lever", "מנוף"],
    [he, "Greenhouse", "חממה"],
    [he, "Remote", "שלט"],
    [he, "Search key", "מקש חיפוש"],
    [ka, "Matches", "მატჩები"],
    [ka, "Applied", "გამოყენებული"],
  ];
  for (const [dictionary, key, wrong] of regressions) {
    assert.notEqual(dictionary[key], wrong, `${key} regressed to ${wrong}`);
  }
});


function sourceHasLiteral(source: string, key: string): boolean {
  if (source.includes(JSON.stringify(key))) return true;
  const single = `'${key.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
  return source.includes(single) || source.includes(`\`${key}\``);
}

test("dictionary keys are all used in the UI and literal t() keys are all translated", () => {
  const source = [
    ...sourceFiles(join(ROOT, "src")),
    ...readdirSync(join(ROOT, "templates"))
      .filter((file) => file.endsWith(".yaml"))
      .map((file) => join(ROOT, "templates", file)),
  ]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  for (const [lang, dictionary] of DICTIONARIES) {
    for (const key of Object.keys(dictionary)) {
      assert.ok(sourceHasLiteral(source, key), `${lang} dictionary has unused key: ${JSON.stringify(key)}`);
    }
  }

  const used = new Set<string>();
  for (const match of source.matchAll(/\bt(?:Global)?\(\s*"((?:[^"\\]|\\.)*)"/g)) {
    const value = decodeLiteral(match[1]);
    if (value !== null) used.add(value);
  }
  for (const match of source.matchAll(/\bt(?:Global)?\([^)\n]*\?\s*"((?:[^"\\]|\\.)*)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    for (const raw of [match[1], match[2]]) {
      const value = decodeLiteral(raw);
      if (value !== null) used.add(value);
    }
  }
  for (const [lang, dictionary] of DICTIONARIES) {
    for (const key of used) {
      assert.ok(key in dictionary, `${lang} dictionary is missing t() key: ${JSON.stringify(key)}`);
    }
  }
});

test("dynamic labels and legal copy are translated in every supported language", () => {
  const keys = [
    "shortlisted", "applied", "screening", "interview", "offer", "rejected", "skipped",
    "Understanding your experience", "Saving your profile",
    "Reading your CV and planning the search", "Reading the open roles",
    "Scoring matches against your CV", "Preparing your matches",
    "Finding companies hiring for your roles", "Reading companies already found",
    "Finding more companies hiring for your roles",
    "month", "year", "hour", "day",
    "Area", "Center", "North", "South", "Jerusalem",
    "Northeast", "Midwest", "West", "Select all", "Clear",
    "Select all {group}", "Clear {group}", "All areas",
    "{count} area selected", "{count} areas selected", "Search areas",
    "No matching areas", "Clear areas", "Remove {area}", "could not save regions",
    "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado",
    "Connecticut", "Delaware", "District of Columbia", "Florida", "Georgia",
    "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky",
    "Louisiana", "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota",
    "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada", "New Hampshire",
    "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota",
    "Ohio", "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island",
    "South Carolina", "South Dakota", "Tennessee", "Texas", "Utah", "Vermont",
    "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
    "Include remote roles outside my selected areas (same country only)", "could not save remote preference",
    "No area selected means all areas. Unknown locations are kept when country matches.",
    "Search title, skills or company",
    "Your note:", "Location:", "Stage:", "Showing {shown} of {total} hidden",
    "{count} posting", "{count} postings", "Remote", "Hybrid", "hybrid",
    "{count} company in the directory", "{count} companies in the directory",
    ...PRIVACY_PARAGRAPHS, PRIVACY_OWNER_PARAGRAPH, ...TERMS_PARAGRAPHS,
  ];
  for (const [lang, dictionary] of DICTIONARIES) {
    for (const key of keys) {
      assert.ok(dictionary[key], `${lang} is missing ${JSON.stringify(key)}`);
    }
  }
});

test("translations are not left in English except universal names and formats", () => {
  const universal = new Set([
    "Ashby", "Comeet", "Greenhouse", "HiBob", "Lever", "Remote OK",
    "SmartRecruiters", "Workable", "Workday", "{label} · {company} — {title}",
  ]);
  for (const [lang, dictionary] of DICTIONARIES) {
    for (const [key, value] of Object.entries(dictionary)) {
      if (universal.has(key)) continue;
      assert.notEqual(value, key, `${lang} left ${JSON.stringify(key)} in English`);
    }
  }
});

test("every structured .env warning key is translated in every supported language", () => {
  const keys = parseEnv(
    "ANTHROPIC_API_KEY=a\nDEEPSEEK_API_KEY=d\nUNKNOWN_KEY=x\n",
  ).warnings.map((warning) => warning.key);
  assert.ok(keys.includes("{ignored} ignored; {used} takes precedence, as in the local server."));
  assert.ok(keys.includes("{key} is not used by the site."));
  for (const [lang, dictionary] of DICTIONARIES) {
    for (const key of keys) {
      assert.ok(dictionary[key], `${lang} is missing ${JSON.stringify(key)}`);
      assert.notEqual(dictionary[key], key, `${lang} left ${JSON.stringify(key)} in English`);
    }
  }
});
