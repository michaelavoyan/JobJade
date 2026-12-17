/*
 * Shared theme choice for static pages and the app shell. Uses the same
 * localStorage key as the React app ("jobjade.theme.v1"): system/light/dark.
 * Loaded synchronously in <head> so the resolved theme applies before paint.
 */
(function () {
  var KEY = "jobjade.theme.v1";
  var root = document.documentElement;
  var current = "system";

  function readStored() {
    try {
      var value = localStorage.getItem(KEY);
      if (value === "light" || value === "dark" || value === "system") return value;
    } catch (error) {
      /* storage unavailable */
    }
    return "system";
  }

  function prefersDark() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function resolved(theme) {
    if (theme === "light" || theme === "dark") return theme;
    return prefersDark() ? "dark" : "light";
  }

  function hasStaticMenus() {
    return document.querySelector("details.theme-menu") !== null;
  }

  function syncMenus(theme) {
    current = theme || readStored();
    var icons = { system: "◐", light: "☀", dark: "☾" };
    var menus = document.querySelectorAll("details.theme-menu");
    for (var i = 0; i < menus.length; i++) {
      var menu = menus[i];
      var summary = menu.querySelector("summary.theme-button");
      var options = menu.querySelectorAll("[data-theme-choice]");
      var activeLabel = "";
      var activeIcon = icons[current] || "◐";
      for (var j = 0; j < options.length; j++) {
        var option = options[j];
        var choice = option.getAttribute("data-theme-choice");
        var active = choice === current;
        option.classList.toggle("active", active);
        option.setAttribute("aria-pressed", active ? "true" : "false");
        if (active) {
          var label = option.querySelector(".theme-option-label");
          if (label) activeLabel = label.textContent || "";
          var optionIcon = option.querySelector(".theme-icon");
          if (optionIcon && optionIcon.textContent) activeIcon = optionIcon.textContent;
        }
      }
      if (!summary) continue;
      var icon = summary.querySelector(".theme-icon");
      if (icon) icon.textContent = activeIcon;
      var labelEl = summary.querySelector(".theme-label");
      if (labelEl) labelEl.textContent = activeLabel;
      var prefix = summary.getAttribute("data-label-prefix");
      if (prefix) summary.setAttribute("aria-label", prefix + ": " + activeLabel);
    }
  }

  function apply(theme) {
    current = theme;
    var resolvedTheme = resolved(theme);
    root.dataset.theme = resolvedTheme;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", resolvedTheme === "dark" ? "#0b0d0e" : "#eff2f1");
    syncMenus(theme);
  }

  function setTheme(theme) {
    current = theme;
    try {
      localStorage.setItem(KEY, theme);
    } catch (error) {
      /* the choice still applies to this page */
    }
    apply(theme);
  }


  function privacyOptOut() {
    var nav = navigator || {};
    return (
      nav.doNotTrack === "1" ||
      window.doNotTrack === "1" ||
      nav.msDoNotTrack === "1" ||
      nav.globalPrivacyControl === true
    );
  }

  function loadAnalyticsBeacon() {
    var meta = document.querySelector('meta[name="jobjade-analytics-token"]');
    if (!meta || privacyOptOut()) return;
    var token = (meta.getAttribute("content") || "").trim();
    if (!token) return;
    var src = "https://static.cloudflareinsights.com/beacon.min.js";
    if (document.querySelector('script[src="' + src + '"]')) return;
    var script = document.createElement("script");
    script.defer = true;
    script.src = src;
    script.setAttribute("data-cf-beacon", JSON.stringify({ token: token }));
    document.head.appendChild(script);
  }

  apply(readStored());

  document.addEventListener("DOMContentLoaded", function () {
    syncMenus(readStored());
    loadAnalyticsBeacon();
  });
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var choice = target.closest("[data-theme-choice]");
    if (choice) {
      var value = choice.getAttribute("data-theme-choice");
      if (value === "system" || value === "light" || value === "dark") setTheme(value);
      var owner = choice.closest("details");
      if (owner) owner.open = false;
      event.preventDefault();
      return;
    }
    var openMenus = document.querySelectorAll("details.lang-menu[open], details.theme-menu[open]");
    for (var i = 0; i < openMenus.length; i++) {
      if (!openMenus[i].contains(target)) openMenus[i].open = false;
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape") return;
    var openMenus = document.querySelectorAll("details.lang-menu[open], details.theme-menu[open]");
    for (var i = 0; i < openMenus.length; i++) openMenus[i].open = false;
  });

  window.addEventListener("storage", function (event) {
    if (event.key !== KEY || !hasStaticMenus()) return;
    apply(readStored());
  });

  if (window.matchMedia) {
    var media = window.matchMedia("(prefers-color-scheme: dark)");
    var onSystemChange = function () {
      if (!hasStaticMenus() || readStored() !== "system") return;
      apply("system");
    };
    if (media.addEventListener) media.addEventListener("change", onSystemChange);
    else if (media.addListener) media.addListener(onSystemChange);
  }
})();
