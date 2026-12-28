import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countryFromLanguage,
  countryFromTimezone,
  marketOptions,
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

test("market launch state comes from the shared option contract", () => {
  const options = marketOptions([
    { code: "IL", label: "Israel", launch: "public" },
    { code: "US", label: "United States", launch: "debug" },
    { code: "ZZ", label: "Exampleland" },
  ]);
  assert.deepEqual(options, [
    { code: "il", label: "Israel", launched: true, debugOnly: false },
    { code: "us", label: "United States", launched: false, debugOnly: true },
    { code: "zz", label: "Exampleland", launched: false, debugOnly: true },
  ]);
  assert.equal(pickLaunchedMarket("US", options), "il");
  assert.equal(pickLaunchedMarket("IL", options), "il");
  assert.equal(pickLaunchedMarket(null, options), "il");
  const withFixture = marketOptions([
    { code: "IL", label: "Israel", launch: "public" },
    { code: "ZZ", label: "Exampleland", launch: "public" },
  ]);
  assert.equal(pickLaunchedMarket("ZZ", withFixture), "zz");
});
