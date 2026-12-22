import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countryFromLanguage,
  countryFromTimezone,
  pickAvailableMarket,
  pickLaunchedMarket,
} from "../src/shared/market-detect.ts";

test("browser language regions are detected without guessing language-only tags", () => {
  assert.equal(countryFromLanguage(["he-IL", "en-US"]), "IL");
  assert.equal(countryFromLanguage(["en-US"]), "US");
  assert.equal(countryFromLanguage(["en-GB"]), "GB");
  assert.equal(countryFromLanguage(["he"]), null);
  assert.equal(countryFromLanguage(["invalid tag", "de-DE"]), "DE");
  assert.equal(countryFromLanguage([]), null);
});

test("time zones map only to shipped markets and unknown zones return null", () => {
  assert.equal(countryFromTimezone("Asia/Jerusalem"), "IL");
  assert.equal(countryFromTimezone("America/New_York"), "US");
  assert.equal(countryFromTimezone("America/Los_Angeles"), "US");
  assert.equal(countryFromTimezone("Europe/Berlin"), null);
  assert.equal(countryFromTimezone(undefined), null);
});

test("detected markets are used only when a matching template is available", () => {
  assert.equal(pickAvailableMarket("US", ["il", "us"]), "us");
  assert.equal(pickAvailableMarket("ils", ["il", "us"]), "il");
  assert.equal(pickAvailableMarket("DE", ["il", "us"]), "il");
  assert.equal(pickAvailableMarket(null, ["il", "us"]), "il");
  assert.equal(pickAvailableMarket("DE", ["ca", "us"]), "ca");
  assert.equal(pickAvailableMarket("DE", []), "il");
});

test("the coming-soon US market is not auto-selected for visitors", () => {
  assert.equal(pickLaunchedMarket("US", ["il", "us"]), "il");
  assert.equal(pickLaunchedMarket("IL", ["il", "us"]), "il");
  assert.equal(pickLaunchedMarket(null, ["il", "us"]), "il");
});
