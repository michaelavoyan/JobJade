import { test } from "node:test";
import assert from "node:assert/strict";
import {
  countryFromLanguage,
  countryFromTimezone,
  pickAvailableMarket,
} from "../src/shared/market-detect.ts";
import {
  marketAvailability,
  marketOptions,
  pickLaunchedMarket,
  visibleMarketOptions,
} from "../src/shared/market-options.ts";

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
  assert.equal(pickAvailableMarket("US", ["il", "us"], "il"), "us");
  assert.equal(pickAvailableMarket("ils", ["il", "us"], "il"), "il");
  assert.equal(pickAvailableMarket("DE", ["il", "us"], "il"), "il");
  assert.equal(pickAvailableMarket(null, ["il", "us"], "il"), "il");
  assert.equal(pickAvailableMarket("DE", ["ca", "us"], "ca"), "ca");
  assert.equal(pickAvailableMarket("DE", [], "il"), "il");
  assert.equal(pickAvailableMarket("DE", ["ca", "us"], ""), "ca");
});

test("market launch state and availability come from the shared option contract", () => {
  const options = marketOptions([
    { code: "IL", label: "Israel", launch: "public" },
    { code: "US", label: "United States", launch: "debug" },
    { code: "ZZ", label: "Exampleland", launch: "debug" },
  ]);
  assert.deepEqual(options, [
    { code: "il", label: "Israel", launch: "public" },
    { code: "us", label: "United States", launch: "debug" },
    { code: "zz", label: "Exampleland", launch: "debug" },
  ]);
  assert.equal(pickLaunchedMarket("US", options), "il");
  assert.equal(pickLaunchedMarket("IL", options), "il");
  assert.equal(pickLaunchedMarket(null, options), "il");
  assert.throws(() => pickLaunchedMarket("US", options, "us"), /not launched/);
  assert.deepEqual(
    visibleMarketOptions(options, false).map((option) => [option.code, option.availability]),
    [
      ["il", "available"],
      ["us", "coming-soon"],
      ["zz", "coming-soon"],
    ],
  );
  assert.deepEqual(
    visibleMarketOptions(options, true).map((option) => [option.code, option.availability]),
    [
      ["il", "available"],
      ["us", "available"],
      ["zz", "available"],
    ],
  );
  assert.equal(marketAvailability(options[0], false), "available");
  const withFixture = marketOptions([
    { code: "IL", label: "Israel", launch: "public" },
    { code: "ZZ", label: "Exampleland", launch: "public" },
  ]);
  assert.equal(pickLaunchedMarket("ZZ", withFixture), "zz");
  const allDebug = marketOptions([{ code: "US", label: "United States", launch: "debug" }]);
  assert.equal(pickLaunchedMarket("US", allDebug), null);
});
