import { test } from "node:test";
import assert from "node:assert/strict";
import { he } from "../src/ui/i18n/he.ts";
import { ru } from "../src/ui/i18n/ru.ts";
import { ka } from "../src/ui/i18n/ka.ts";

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
  const hint = "Add your CV to unlock search and filters. Your matches appear here after the first search — title, company, fit score and why it fits.";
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

