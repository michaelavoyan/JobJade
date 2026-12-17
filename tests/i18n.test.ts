import { test } from "node:test";
import assert from "node:assert/strict";
import { he } from "../src/ui/i18n/he.ts";
import { ru } from "../src/ui/i18n/ru.ts";

test("Hebrew and Russian dictionaries cover the same keys with placeholders intact", () => {
  assert.deepEqual(Object.keys(he), Object.keys(ru));
  for (const [key, value] of Object.entries(he)) {
    assert.ok(value.trim(), `empty Hebrew translation for ${key}`);
    for (const placeholder of key.match(/\{\w+\}/g) ?? []) {
      assert.ok(value.includes(placeholder), `Hebrew ${key} lost ${placeholder}`);
      assert.ok(ru[key].includes(placeholder), `Russian ${key} lost ${placeholder}`);
    }
  }
  for (const [key, value] of Object.entries(ru)) assert.ok(value.trim(), `empty Russian translation for ${key}`);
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
  ];
  for (const [dictionary, key, wrong] of regressions) {
    assert.notEqual(dictionary[key], wrong, `${key} regressed to ${wrong}`);
  }
});

