/* EziTrd landing page: English / Amharic switch.
   English is the markup itself. Amharic text comes from assets/i18n-am.js, keyed by each element's data-i18n id.
   Product screenshots and sample screens are left in English on purpose (they are fictional sample data). */
(function () {
  "use strict";
  var AM = window.EZITRD_AM;
  if (!AM || !window.EZITRD) return;
  var KEY = "ezitrd-lang";
  var nodes = Array.prototype.slice.call(document.querySelectorAll("[data-i18n]"));
  var buttons = Array.prototype.slice.call(document.querySelectorAll(".lang [data-lang]"));
  var en = { title: document.title, aria: [] };
  var descEl = document.querySelector('meta[name="description"]');
  var ogT = document.querySelector('meta[property="og:title"]');
  var ogD = document.querySelector('meta[property="og:description"]');
  en.desc = descEl && descEl.content; en.ogT = ogT && ogT.content; en.ogD = ogD && ogD.content;
  nodes.forEach(function (n) { n.setAttribute("data-en", n.innerHTML); });
  AM.aria.forEach(function (a) { var el = document.querySelector(a[0]); en.aria.push(el ? el.getAttribute(a[1]) : null); });

  function stored() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function remember(l) { try { localStorage.setItem(KEY, l); } catch (e) {} }

  function apply(lang, save) {
    var am = lang === "am";
    nodes.forEach(function (n) { n.innerHTML = am ? AM.s[n.getAttribute("data-i18n")] : n.getAttribute("data-en"); });
    document.documentElement.lang = am ? "am" : "en";
    EZITRD.lang = lang;
    document.title = am ? AM.meta.title : en.title;
    if (descEl) descEl.content = am ? AM.meta.description : en.desc;
    if (ogT) ogT.content = am ? AM.meta.ogTitle : en.ogT;
    if (ogD) ogD.content = am ? AM.meta.ogDescription : en.ogD;
    AM.aria.forEach(function (a, i) {
      var el = document.querySelector(a[0]);
      if (el && en.aria[i] !== null) el.setAttribute(a[1], am ? a[2] : en.aria[i]);
    });
    buttons.forEach(function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-lang") === lang); });
    if (save) remember(lang);
    document.dispatchEvent(new CustomEvent("ezitrd:lang", { detail: lang }));
  }

  buttons.forEach(function (b) { b.addEventListener("click", function () { apply(b.getAttribute("data-lang"), true); }); });

  var q = new URLSearchParams(location.search).get("lang");
  var forced = document.documentElement.getAttribute("data-default-lang");
  var start = q === "am" || q === "en" ? q : (forced || stored() || ((navigator.language || "").toLowerCase().indexOf("am") === 0 ? "am" : "en"));
  EZITRD.setLang = function (l) { apply(l, true); };
  if (start === "am") apply("am", false);
})();
