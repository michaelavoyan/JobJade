import { test } from "node:test";
import assert from "node:assert/strict";
import { clean, detectLang, jobId, repairMojibake } from "../src/engine/enrich/normalize.ts";
import { commissionHeavy, extractComp, toMonthly } from "../src/engine/enrich/comp.ts";
import { canonicalLocation } from "../src/engine/enrich/location.ts";
import { buildJob } from "../src/engine/enrich/index.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { templatesDir } from "../src/engine/util.ts";
import type { Market } from "../src/engine/config.ts";

const MARKERS = {
  ILS: ["₪", 'ש"ח', "ils", "nis", "שקל", "שקלים"],
  USD: ["$", "usd"],
};
const IL = { markers: MARKERS, defaultPeriod: "month" as const };

test("clean strips tags, scripts and entities", () => {  const html = `<div><script>alert(1)</script><p>Hello&nbsp;world &amp; friends</p><br/><li>a</li></div>`;
  const out = clean(html);
  assert.ok(!out.includes("<p>"));
  assert.ok(!out.includes("alert"));
  assert.ok(out.includes("Hello world & friends"));
  assert.ok(out.includes("• a"));
});

test("clean is stable under repeated cleaning", () => {
  const once = clean("<p>a  <b>b</b></p>");
  assert.equal(clean(once), once);
});

test("detectLang separates Hebrew, English and mixed", () => {
  assert.equal(detectLang("We are hiring a senior Android engineer to lead our mobile team."), "en");
  assert.equal(
    detectLang("אנחנו מגייסים מהנדס תוכנה בכיר להובלת צוות מובייל בחברה גדולה במרכז הארץ."),
    "he",
  );
  assert.equal(
    detectLang("We are hiring an Android engineer. דרוש מהנדס תוכנה."),
    "mixed",
  );
  assert.equal(detectLang("short"), "und");
});

test("extractComp reads a monthly shekel range", () => {
  const comp = extractComp('שכר: 45,000 ש"ח לחודש, כולל אופציות', IL);
  assert.ok(comp);
  assert.equal(comp!.amount, 45000);
  assert.equal(comp!.period, "month");
  assert.equal(comp!.currency, "ILS");
});

test("extractComp reads a K suffix", () => {
  const comp = extractComp("Salary: 50K NIS per month", IL);
  assert.equal(comp!.amount, 50000);
});

test("extractComp handles a non-shekel currency from config", () => {
  const comp = extractComp("Compensation: $12,000 per month", IL);
  assert.equal(comp!.currency, "USD");
  assert.equal(comp!.amount, 12000);
});

test("extractComp assumes a US annual salary when no period is stated", () => {
  const comp = extractComp("Base salary: $150,000", {
    markers: { USD: ["$"] },
    defaultPeriod: "year",
  });
  assert.equal(comp!.period, "year");
  assert.equal(comp!.currency, "USD");
  assert.equal(toMonthly(comp), 12500);
});

test("extractComp refuses numbers without a currency marker", () => {
  assert.equal(
    extractComp("Join us, 2024 was a great year and we have 45000 customers.", IL),
    undefined,
  );
});

test("extractComp does not treat words containing 'ils' as a currency", () => {
  assert.equal(extractComp("See details at https://acme.com/622653", IL), undefined);
});

test("extractComp ignores unrealistic amounts", () => {
  assert.equal(extractComp("Budget: ₪2,000,000 for the project", IL), undefined);
});

test("extractComp is a no-op when no markers are configured", () => {
  assert.equal(extractComp("Salary: 45,000 ₪ per month", { markers: {} }), undefined);
});

test("toMonthly normalises a yearly salary", () => {
  assert.equal(toMonthly({ amount: 600000, currency: "ILS", period: "year" }), 50000);
  assert.equal(toMonthly({ amount: 45000, currency: "ILS", period: "month" }), 45000);
});

test("canonicalLocation maps Hebrew city names", () => {
  const aliases = { "תל אביב": "Tel Aviv", "הרצליה": "Herzliya", "מרחוק": "Remote" };
  const r = canonicalLocation(["תל אביב-יפו"], aliases);
  assert.deepEqual(r.cities, ["Tel Aviv"]);
  assert.equal(r.remote, false);
});

test("canonicalLocation detects remote and hybrid separately", () => {
  const remote = canonicalLocation(["Remote - Israel"], {});
  assert.equal(remote.remote, true);
  assert.equal(remote.hybrid, false);
  const hybrid = canonicalLocation(["Hybrid - Tel Aviv"], {});
  assert.equal(hybrid.remote, false);
  assert.equal(hybrid.hybrid, true);
  assert.deepEqual(hybrid.cities, [], "hybrid work-mode text is not a city");
  const hebrew = canonicalLocation(["היברידי"], {});
  assert.equal(hebrew.remote, false);
  assert.equal(hebrew.hybrid, true);
  assert.deepEqual(hebrew.cities, []);
  const withAlias = canonicalLocation(["Hybrid", "Tel Aviv"], { "Tel Aviv": "Tel Aviv" });
  assert.deepEqual(withAlias.cities, ["Tel Aviv"]);
  assert.equal(withAlias.hybrid, true);
});

test("buildJob stores hybrid from the location and raw adapter flag", () => {
  const fromLocation = buildJob(
    {
      source: "test",
      company: "Acme",
      title: "Engineering Manager",
      url: "https://example.com/job",
      locations: ["Hybrid - Tel Aviv"],
      description: "Lead the team.",
    },
    { ...IL, city_aliases: {}, country: "IL", currency: "ILS", comp_period: "month", currency_markers: MARKERS } as unknown as Market,
  );
  assert.equal(fromLocation.hybrid, true);
  assert.equal(fromLocation.remote, false);
  const fromAdapter = buildJob(
    {
      source: "test",
      company: "Acme",
      title: "Engineering Manager",
      url: "https://example.com/job",
      locations: ["Tel Aviv"],
      hybrid: true,
      description: "Lead the team.",
    },
    { ...IL, city_aliases: {}, country: "IL", currency: "ILS", comp_period: "month", currency_markers: MARKERS } as unknown as Market,
  );
  assert.equal(fromAdapter.hybrid, true);
  assert.equal(fromAdapter.remote, false);
});



test("jobId is order independent for locations", () => {
  const a = jobId("Acme", "Engineering Manager", ["Tel Aviv", "Herzliya"]);
  const b = jobId("Acme", "Engineering Manager", ["Herzliya", "Tel Aviv"]);
  assert.equal(a, b);
  const c = jobId("Acme", "Engineering Manager", ["Haifa"]);
  assert.notEqual(a, c);
});

test("repairMojibake fixes double-encoded UTF-8", () => {
  assert.equal(repairMojibake("doctor\u00e2\u0080\u0099s office"), "doctor\u2019s office");
  assert.equal(repairMojibake("f\u00c3\u00bcr"), "f\u00fcr");
});

test("repairMojibake fixes Arabic decoded as Windows-1252", () => {
  assert.equal(repairMojibake("Ù…Ø³Ù‚Ø·"), "مسقط");
});

test("repairMojibake leaves correctly encoded text alone", () => {
  assert.equal(repairMojibake("f\u00fcr"), "f\u00fcr");
  assert.equal(repairMojibake("naive"), "naive");
  assert.equal(repairMojibake("Café … yes"), "Café … yes");
  assert.equal(repairMojibake("Tel Aviv — Israel"), "Tel Aviv — Israel");
});

test("repairMojibake keeps the original when the repair is not clean", () => {
  const broken = "Caf\u00e9 \u0085 trailing";
  assert.equal(repairMojibake(broken), broken);
});

test("clean repairs mojibake inside a description", () => {
  const out = clean("Gr\u00c3\u00bc\u00c3\u009fe \u00c3\u00a4us M\u00c3\u00bcnchen, doctor\u00e2\u0080\u0099s office");
  assert.ok(out.includes("doctor\u2019s office"));
  assert.ok(!out.includes("\u00e2\u0080"));
});

test("clean strips HTML that arrives escaped", () => {
  const out = clean("&lt;div&gt;&lt;p&gt;Real text&lt;/p&gt;&lt;/div&gt;");
  assert.ok(!out.includes("<div>"), "escaped markup must not survive");
  assert.ok(out.includes("Real text"));
});

test("commission-heavy text is recognised in both languages", () => {
  assert.equal(commissionHeavy("OTE 40,000 ₪"), true);
  assert.equal(commissionHeavy("on-target earnings included"), true);
  assert.equal(commissionHeavy("base + commission"), true);
  assert.equal(commissionHeavy("שכר בסיס ועמלות"), true);
  assert.equal(commissionHeavy("בונוס מכירות"), true);
  assert.equal(commissionHeavy("monthly salary 40,000 ₪"), false);
});

test("a US posting gets annual USD pay and a canonical US city", () => {
  const usMarket = parse(
    readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
  ) as unknown as Market;
  const job = buildJob(
    {
      source: "test",
      company: "Acme",
      title: "Engineering Manager",
      url: "https://example.com/1",
      locations: ["San Francisco, CA"],
      description: "Base salary: $180,000.",
    },
    usMarket,
  );
  assert.equal(job.country, "US");
  assert.deepEqual(job.locations, ["San Francisco Bay Area"]);
  assert.equal(job.comp?.currency, "USD");
  assert.equal(job.comp?.period, "year");
  assert.equal(job.comp?.amount, 180_000);
});

test("buildJob drops unsafe or malformed job URLs", () => {
  const market = parse(
    readFileSync(join(templatesDir(), "market.us.yaml"), "utf8"),
  ) as unknown as Market;
  for (const url of ["javascript:alert(1)", "data:text/html,x", "ftp://example.com/a", "not a url", ""]) {
    const job = buildJob(
      {
        source: "test",
        company: "Example Corp",
        title: "Engineer",
        url,
        locations: ["Tel Aviv"],
        description: "",
      },
      market,
    );
    assert.equal(job.url, "", url);
  }
  const ok = buildJob(
    {
      source: "test",
      company: "Example Corp",
      title: "Engineer",
      url: "http://example.com/job",
      locations: ["Tel Aviv"],
      description: "",
    },
    market,
  );
  assert.equal(ok.url, "http://example.com/job");
});
