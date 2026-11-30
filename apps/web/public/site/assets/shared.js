/* EziTrd marketing site: shared helpers */
window.EZITRD = {
  /* Endpoints the real application must provide. */
  signupUrl: "/api/signup",
  loginUrl: "/api/auth/login",
  findWorkspaceUrl: "/api/auth/find-workspace",
  forgotUrl: "/api/auth/forgot-password",
  /* The server writes the tenant address template on <html data-tenant-url="https://{subdomain}.ezitrd.com">
     (apps/web/src/server/site.ts), so links work on ezitrd.com and on localhost alike. The reserved-address list
     lives only in the database (seed reserved_subdomains.sql); the server answers "taken" for those (D-147). */
  tenantUrl: document.documentElement.getAttribute("data-tenant-url") || "https://{subdomain}.ezitrd.com",
  rootDomain: "",

  /* Language: "en" or "am". Amharic strings are added by assets/i18n-am.js. */
  lang: "en",
  messages: {
    en: {
      ws_empty: "Enter a workspace address, for example abebe-trading.",
      ws_short: "Use at least 3 characters.",
      ws_long: "Use 30 characters or fewer.",
      ws_letter: "Start with a letter.",
      ws_chars: "Use only lowercase letters, numbers and hyphens.",
      ws_hyphen_end: "Don't end with a hyphen.",
      ws_hyphen_double: "Don't use two hyphens in a row.",
      e_business: "Enter your business name.",
      e_name: "Enter your name.",
      e_phone: "Enter 9 digits, for example 911 234 567.",
      e_email: "Enter a valid email address.",
      e_terms: "Tick the box to continue.",
      creating: "Creating...",
      create: "Create my workspace",
      srv_ws_taken: "That address is taken. Try another.",
      srv_email: "Use a different email address.",
      srv_mail: "We could not send the confirmation email just now. Try again in a few minutes.",
      srv_rate: "Too many attempts. Wait a while and try again.",
      srv_generic: "We could not create your workspace. Check your details and try again.",
      net_error: "We could not reach EziTrd. Check your internet connection and try again.",
      sim_units: "{n} units",
      sim_used: "{t} of {b} used",
      sim_each: "{c} each",
      sim_note_over: "You only hold {n} units, so the sale is capped there.",
      sim_note_zero: "Enter how many units you sell to see which batches are used.",
      sim_note_margin: "Margin is <strong>{m}%</strong>. If you had priced this off your newest batch cost, you would have believed it was {n}%.",
      bill_monthly: "Billed monthly",
      bill_yearly: "Billed ETB {n} once a year",
      was_price: "Launch price. Usual price {n} a month",
      menu_open: "Open menu",
      menu_close: "Close menu",
      money: "ETB {n}"
    }
  },
  /* Translated message for the current language, with {name} placeholders filled from vars. */
  t: function (key, vars) {
    var m = (this.messages[this.lang] || {})[key];
    if (m === undefined) m = this.messages.en[key] || key;
    if (vars) for (var k in vars) m = m.split("{" + k + "}").join(vars[k]);
    return m;
  },
  money: function (n) {
    return this.t("money", { n: Math.round(Math.abs(n)).toLocaleString("en-US") }).replace(/^/, n < 0 ? "-" : "");
  },

  /* QUICKLOGIN: remember the last workspace on this device so returning people skip the address step. */
  rememberWorkspace: function (slug) { try { localStorage.setItem("ezitrd:ws", slug); } catch (e) {} },
  forgetWorkspace: function () { try { localStorage.removeItem("ezitrd:ws"); } catch (e) {} },
  lastWorkspace: function () {
    try { var v = (localStorage.getItem("ezitrd:ws") || "").toLowerCase(); return v && !this.checkWorkspace(v) ? v : ""; }
    catch (e) { return ""; }
  },
  /* The tenant's own subdomain, so the session (a host-only cookie) lives there and never on ezitrd.com. */
  loginPageFor: function (slug) {
    return this.tenantUrl.replace("{subdomain}", slug) + "/login";
  },
  /* "https://abebe.ezitrd.com/login" or "abebe.ezitrd.com" typed into the box -> "abebe". */
  cleanWorkspace: function (v) {
    v = (v || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    var root = "." + this.rootDomain;
    var i = v.indexOf(root.replace(/:\d+$/, ""));
    return i > 0 ? v.slice(0, i) : v;
  },

  /* Returns "" when valid, or a message the person can act on. Server must validate again. */
  checkWorkspace: function (v) {
    v = (v || "").trim().toLowerCase();
    if (!v) return this.t("ws_empty");
    if (v.length < 3) return this.t("ws_short");
    if (v.length > 30) return this.t("ws_long");
    if (!/^[a-z]/.test(v)) return this.t("ws_letter");
    if (!/^[a-z0-9-]+$/.test(v)) return this.t("ws_chars");
    if (/-$/.test(v)) return this.t("ws_hyphen_end");
    if (/--/.test(v)) return this.t("ws_hyphen_double");
    return "";
  },
  slugify: function (s) {
    return (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/g, "");
  },
  checkEmail: function (v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test((v || "").trim());
  },
  post: function (url, body) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body)
    });
  }
};
/* Root domain from the template ("{subdomain}.ezitrd.com" -> "ezitrd.com"), and the ".ezitrd.com" shown after
   each address box follows it (".localhost:3000" in development). */
EZITRD.rootDomain = EZITRD.tenantUrl.replace(/^https?:\/\/\{subdomain\}\./, "");
Array.prototype.forEach.call(document.querySelectorAll(".ws-input > span"), function (el) {
  el.textContent = "." + EZITRD.rootDomain;
});
