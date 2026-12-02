/* EziTrd marketing site: shared helpers */
window.EZITRD = {
  /* Endpoints the real application must provide. */
  signupUrl: "/api/signup",
  loginUrl: "/api/auth/login",
  forgotUrl: "/api/auth/forgot-password",
  /* D-152: one address for every business; the sign-in page (/login) finds the business from the email and
     password, so the site no longer needs workspace addresses. */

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
