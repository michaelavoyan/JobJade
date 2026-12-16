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
