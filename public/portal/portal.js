/* OSS WASM developer portal. No dependencies. Every value from the API is written with textContent, never as markup.
   The session token lives in memory and sessionStorage only. A secret key is kept only inside the open dialog. */
(function () {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  var TOKEN_KEY = "oss.dev.token";
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  var state = { token: null, exp: 0, me: null, info: null, flash: null, pendingEmail: "" };
  var renderGen = 0;
  var toastTimer = 0;

  // ---- tiny DOM helpers (same approach as the dashboard) ------------------------------------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  function setStyle(el, css) {
    css.split(";").forEach(function (decl) {
      var i = decl.indexOf(":");
      if (i > 0) el.style.setProperty(decl.slice(0, i).trim(), decl.slice(i + 1).trim());
    });
  }
  function node(ns, tag, attrs, kids) {
    var el = ns ? document.createElementNS(SVG, tag) : document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") el.textContent = v;
      else if (k === "style") setStyle(el, String(v));
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
    (function add(list) {
      list.forEach(function (c) {
        if (c === null || c === undefined || c === false) return;
        if (Array.isArray(c)) return add(c);
        el.appendChild(typeof c === "object" ? c : document.createTextNode(String(c)));
      });
    })(kids || []);
    return el;
  }
  function h(tag, attrs) { return node(false, tag, attrs, Array.prototype.slice.call(arguments, 2)); }
  function s(tag, attrs) { return node(true, tag, attrs, Array.prototype.slice.call(arguments, 2)); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  var ICONS = {
    copy: "M9 9h11v11H9zM5 15V4h11",
    check: "M5 12.5l4.5 4.5L19 7",
    x: "M6 6l12 12M18 6L6 18",
    plus: "M12 5v14M5 12h14",
    trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
    refresh: "M20 11a8 8 0 1 0-2 5.5M20 4v7h-7",
    key: "M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4",
    arrow: "M5 12h14M13 6l6 6-6 6",
    back: "M19 12H5M11 6l-6 6 6 6",
    eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
    eyeoff: "M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 4-.8M9.9 9.9a3 3 0 0 0 4.2 4.2",
    clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
    server: "M3 4h18v6H3zM3 14h18v6H3zM7 7h.01M7 17h.01",
    game: "M6 8h12a4 4 0 0 1 4 4v2a3 3 0 0 1-5 2l-1-1H8l-1 1a3 3 0 0 1-5-2v-2a4 4 0 0 1 4-4zM7 10.5v3M5.5 12h3M16 11.5h.01M18 13h.01",
    warn: "M12 3l10 18H2zM12 10v5M12 18h.01",
    out: "M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M15 8l4 4-4 4M19 12H9"
  };
  function icon(name, cls) { return s("svg", { "class": "ic" + (cls ? " " + cls : ""), viewBox: "0 0 24 24", "aria-hidden": "true" }, s("path", { d: ICONS[name] })); }
  function iconBtn(name, label, extra) {
    var a = { "class": "btn sm " + ((extra && extra.cls) || ""), type: "button", "aria-label": label, title: label };
    if (extra && extra.onclick) a.onclick = extra.onclick;
    return h("button", a, icon(name));
  }

  // ---- formatting -----------------------------------------------------------------------------
  function bytes(n) {
    if (n === null || n === undefined) return "-";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0, v = Math.abs(n);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v.toFixed(0) : v.toFixed(v >= 100 ? 0 : 1)) + " " + u[i];
  }
  function num(n) { return n === null || n === undefined ? "-" : Number(n).toLocaleString(); }
  function dur(sec) {
    sec = Math.max(0, Math.floor(sec));
    var d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return d + "d " + hr + "h";
    if (hr) return hr + "h " + m + "m";
    if (m) return m + "m";
    return sec + "s";
  }
  function when(ms) { return ms ? new Date(ms).toLocaleString() : "-"; }
  function ago(ms) { return ms ? dur((Date.now() - ms) / 1000) + " ago" : "never"; }

  // ---- toast, copy ----------------------------------------------------------------------------
  function toast(text) {
    var t = $("#toast");
    t.textContent = text;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 2600);
  }
  function copyText(text, done) {
    function fallback() {
      var holder = document.querySelector("dialog[open]") || document.body;
      var ta = h("textarea", { "class": "offscreen", "aria-hidden": "true", tabindex: "-1", readonly: true });
      ta.value = text;
      holder.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      holder.removeChild(ta);
      if (ok) done(); else toast("Copy failed. Select the text and copy it by hand.");
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }
  /** Copy button: swaps to a check mark for a moment (works inside a modal dialog, where the toast is hidden). */
  function copyBtn(getText, label, extraCls) {
    var btn = h("button", { "class": "btn " + (extraCls || "sm"), type: "button", "aria-label": label, title: label }, icon("copy"));
    btn.addEventListener("click", function () {
      copyText(getText(), function () {
        clear(btn).appendChild(icon("check"));
        btn.title = "Copied";
        toast("Copied");
        setTimeout(function () { clear(btn).appendChild(icon("copy")); btn.title = label; }, 1500);
      });
    });
    return btn;
  }

  // ---- session ------------------------------------------------------------------------------------
  function jwtExp(token) {
    try {
      var p = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      return (JSON.parse(atob(p)).exp || 0) * 1000;
    } catch (e) { return 0; }
  }
  function setToken(token) {
    state.token = token;
    state.exp = jwtExp(token);
    try { sessionStorage.setItem(TOKEN_KEY, token); } catch (e) { /* storage blocked: memory only */ }
  }
  function dropSession() {
    state.token = null; state.exp = 0; state.me = null;
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  }
  function endSession(message, info) {
    dropSession();
    state.flash = message ? { text: message, info: !!info } : null;
    closeDialogs();
    go("login");
  }
  function closeDialogs() {
    var c = $("#confirm");
    if (c.open) c.close("");
  }
  function expired() { return state.token && state.exp && state.exp <= Date.now(); }

  // ---- API ----------------------------------------------------------------------------------------
  function api(method, path, body) {
    var headers = {};
    if (state.token) headers.authorization = "Bearer " + state.token;
    var init = { method: method, headers: headers, cache: "no-store", credentials: "omit" };
    if (body !== undefined) { headers["content-type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch(path, init).then(function (res) {
      return res.text().then(function (text) {
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
        var out = { status: res.status, data: data };
        if (state.token && !/^\/v1\/dev\/login/.test(path)) {
          if (res.status === 401) endSession("Your session ended. Log in again.", true);
          else if (res.status === 403 && data.error === "not_approved") endSession("This developer account is not active.", false);
        }
        return out;
      });
    }, function () {
      return { status: 0, data: {} };
    });
  }
  function errText(res, fallback) {
    if (res.status === 0) return "Cannot reach the backend. Check your connection.";
    if (res.status === 429 && !(res.data && res.data.error === "quota_exceeded")) return "Too many requests. Wait a few minutes and try again.";
    if (res.data && res.data.message) return res.data.message;
    return (fallback || "Something went wrong") + " (" + res.status + ").";
  }

  // ---- routing --------------------------------------------------------------------------------------
  function go(name) {
    var target = "#/" + name;
    if (location.hash === target) route(); else location.hash = target;
  }
  function setTitle(t) { document.title = (t ? t + " - " : "") + "OSS WASM developer portal"; }
  function mount(el, narrow) {
    var view = $("#view");
    view.className = narrow ? "narrow" : "";
    clear(view).appendChild(el);
  }
  function chrome() {
    var authed = !!state.token && !!state.info && state.info.hosted;
    $("#nav").hidden = !authed;
    $("#logout-btn").hidden = !authed;
    var name = (location.hash.replace(/^#\/?/, "").split("/")[0]) || "";
    Array.prototype.forEach.call(document.querySelectorAll("#nav a"), function (a) {
      var on = (a.getAttribute("data-nav") === "games" && (name === "games" || name === "game")) || a.getAttribute("data-nav") === name;
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }

  function route() {
    var gen = ++renderGen;
    if (!state.info) return;
    if (!state.info.hosted) { chrome(); return viewSelfHosted(); }
    if (expired()) { endSession("Your session ended. Log in again.", true); return; }
    var parts = location.hash.replace(/^#\/?/, "").split("/");
    var name = parts[0] || "";
    var open = { login: 1, signup: 1, pending: 1 };
    if (!state.token && !open[name]) return go("login");
    if (state.token && (name === "" || open[name])) return go("games");
    chrome();
    var done = function () { if (gen === renderGen) { var v = $("#view"); v.focus({ preventScroll: true }); } };
    var p;
    if (name === "signup") p = viewSignup();
    else if (name === "pending") p = viewPending();
    else if (name === "login") p = viewLogin();
    else if (name === "games") p = viewGames(gen);
    else if (name === "game" && parts[1]) p = viewGame(decodeURIComponent(parts[1]), gen);
    else if (name === "account") p = viewAccount();
    else return go(state.token ? "games" : "login");
    Promise.resolve(p).then(done);
  }

  // ---- shared widgets ------------------------------------------------------------------------------
  function msgEl() { return h("p", { "class": "msg", role: "alert" }); }
  function showMsg(el, text, info) { el.textContent = text || ""; el.className = "msg" + (info ? " info" : ""); }
  function field(id, label, attrs, hint) {
    var a = { id: id, name: id };
    for (var k in attrs) a[k] = attrs[k];
    var input = h("input", a);
    var hintEl = h("div", { "class": "hint", id: id + "-hint" }, hint || "");
    input.setAttribute("aria-describedby", id + "-hint");
    return { wrap: h("div", { "class": "fld" }, h("label", { "for": id }, label), input, hintEl), input: input, hint: hintEl };
  }
  function badge(status) { return h("span", { "class": "badge " + status, text: status }); }
  function usageBar(label, used, max, fmt) {
    var p = max > 0 ? Math.min(100, (used / max) * 100) : (used > 0 ? 100 : 0);
    var cls = p >= 90 ? " bad" : p >= 75 ? " warn" : "";
    return h("div", { "class": "u" },
      h("div", { "class": "u-top" }, h("span", { text: label }), h("b", { text: fmt(used) + " / " + fmt(max) })),
      h("div", { "class": "bar" + cls, role: "img", "aria-label": label + " " + Math.round(p) + " percent" }, h("i", { style: "--w:" + p.toFixed(1) + "%" })));
  }
  /** Usage block: same height while loading and when filled, so nothing jumps. */
  function usageBlock(game) {
    var box = h("div", { "class": "usage", "aria-busy": "true" }, [0, 1, 2, 3].map(function () { return h("div", { "class": "skel" }); }));
    api("GET", "/v1/dev/games/" + encodeURIComponent(game.id) + "/usage").then(function (res) {
      if (!box.isConnected && !box.parentNode) return;
      box.removeAttribute("aria-busy");
      clear(box);
      if (res.status !== 200) { box.appendChild(h("p", { "class": "muted small", text: errText(res, "Usage unavailable") })); return; }
      var u = res.data, q = u.quotas;
      box.appendChild(usageBar("Players", u.players, q.maxPlayers, num));
      box.appendChild(usageBar("Servers", u.servers, q.maxServers, num));
      box.appendChild(usageBar("Save data", u.saveBytes, q.maxSaveBytesTotal, bytes));
      box.appendChild(usageBar("Requests this minute", u.requests.thisMinute, q.requestsPerMinute, num));
      box.appendChild(h("div", { "class": "u-top" }, h("span", { text: "Requests today" }), h("b", { text: num(u.requests.today) })));
    });
    return box;
  }
  function gameIdBox(id) {
    var code = h("code", { text: id, "aria-label": "Game ID " + id });
    return h("div", null,
      h("div", { "class": "cap", text: "Game ID" }),
      h("div", { "class": "gid" }, code, copyBtn(function () { return id; }, "Copy Game ID", "icon")));
  }

  // ---- dialogs ---------------------------------------------------------------------------------------
  /** Confirm dialog. o: {title, text, danger, okIcon, okLabel, select:{label, options:[[value,text]]}, expect}. Resolves {value} or null. */
  function ask(o) {
    return new Promise(function (resolve) {
      var dlg = $("#confirm");
      var form = clear($("#confirm-form"));
      var input = null, select = null;
      var ok = h("button", { "class": "btn " + (o.danger ? "fill-bad" : "primary"), type: "submit", value: "ok", "aria-label": o.okLabel || "Confirm", title: o.okLabel || "Confirm" }, icon(o.okIcon || "check"));
      var cancel = h("button", { "class": "btn", type: "button", "aria-label": "Cancel", title: "Cancel", onclick: function () { dlg.close(""); } }, icon("x"));
      form.appendChild(h("h2", { id: "confirm-title", "class": o.danger ? "bad" : "" }, icon(o.danger ? "warn" : "key"), o.title));
      form.appendChild(h("p", { text: o.text }));
      if (o.select) {
        select = h("select", { id: "confirm-select", "aria-label": o.select.label }, o.select.options.map(function (op) { return h("option", { value: op[0], text: op[1] }); }));
        form.appendChild(h("div", { "class": "fld" }, h("label", { "for": "confirm-select", text: o.select.label }), select));
      }
      if (o.expect) {
        input = h("input", { id: "confirm-input", type: "text", autocomplete: "off", spellcheck: "false", "aria-label": "Type " + o.expect + " to confirm", placeholder: o.expect });
        ok.disabled = true;
        input.addEventListener("input", function () { ok.disabled = input.value.trim() !== o.expect; });
        form.appendChild(h("div", { "class": "fld" }, h("label", { "for": "confirm-input", text: "Type the ID shown below to confirm" }), input));
      }
      form.appendChild(h("div", { "class": "row end" }, cancel, ok));
      dlg.setAttribute("aria-labelledby", "confirm-title");
      dlg.addEventListener("close", function () {
        var res = dlg.returnValue === "ok" ? { value: select ? select.value : input ? input.value.trim() : true } : null;
        clear(form);
        resolve(res);
      }, { once: true });
      dlg.returnValue = "";
      dlg.showModal();
      (input || select || cancel).focus();
    });
  }

  var KIND_HINT = {
    server: "Server key: secret. Only on the dedicated server (environment variable). Never in a game build.",
    build: "Build key: a public identifier shipped inside the game. Optional.",
    dev: "Dev key: secret. Only for tools that publish achievements. Never in a game build."
  };

  /** Shows a new key once. The dialog cannot be closed until "I saved it" is ticked; its content is removed on close. */
  function showSecret(res, rotated) {
    var dlg = $("#secret");
    var form = clear($("#secret-form"));
    var saved = false;
    var code = h("code", { id: "secret-value", text: res.key });
    var check = h("input", { type: "checkbox", id: "secret-saved" });
    var done = h("button", { "class": "btn primary", type: "submit", value: "done", disabled: true, "aria-label": "Close", title: "Close" }, icon("check"));
    check.addEventListener("change", function () { saved = check.checked; done.disabled = !saved; });
    form.appendChild(h("h2", { id: "secret-title" }, icon("key"), rotated ? "New key (rotated)" : "New key"));
    form.appendChild(h("p", { text: "This is the only time the full key is shown. Copy it now and store it safely." }));
    form.appendChild(h("div", { "class": "keybox" }, code, copyBtn(function () { return code.textContent; }, "Copy key", "")));
    form.appendChild(h("p", { "class": "muted small", text: KIND_HINT[res.kind] || "" }));
    if (rotated && res.oldKeyExpiresAt) form.appendChild(h("p", { "class": "muted small", text: "The old key stops working at " + when(res.oldKeyExpiresAt) + "." }));
    form.appendChild(h("label", { "class": "check", "for": "secret-saved" }, check, h("span", { text: "I saved it" })));
    form.appendChild(h("div", { "class": "row end" }, done));
    dlg.oncancel = function (e) {
      if (!saved) { e.preventDefault(); toast("Tick \"I saved it\" before closing."); }
    };
    dlg.onclose = function () {
      if (!saved) { dlg.showModal(); return; } // some browsers close on a second Escape: reopen, the key is still in the page
      dlg.onclose = null;
      dlg.oncancel = null;
      code.textContent = "";
      clear(form);
      res.key = "";
    };
    dlg.returnValue = "";
    dlg.showModal();
    check.focus();
  }

  // ---- views --------------------------------------------------------------------------------------------
  function viewSelfHosted() {
    setTitle("Self-hosted");
    mount(h("div", { "class": "auth notice" },
      icon("server", "big"),
      h("h1", { text: "This backend is self-hosted" }),
      h("p", { text: "There are no developer accounts here. Whoever runs this backend manages it themselves." }),
      h("p", { text: "Use Game ID \"default\" in your game settings." })), true);
  }

  function viewLoadError() {
    setTitle("Unavailable");
    mount(h("div", { "class": "auth notice" },
      icon("warn", "big"),
      h("h1", { text: "Cannot reach the backend" }),
      h("p", { text: "The portal could not load its settings." }),
      h("button", { "class": "btn primary", type: "button", "aria-label": "Retry", title: "Retry", onclick: boot }, icon("refresh"))), true);
  }

  function passwordField(id, label, autocomplete, withHint) {
    var f = field(id, label, { type: "password", autocomplete: autocomplete, required: true, spellcheck: "false", maxlength: "200" }, withHint || "");
    var show = h("button", { "class": "btn", type: "button", "aria-label": "Show password", "aria-pressed": "false", title: "Show password" }, icon("eye"));
    show.addEventListener("click", function () {
      var on = f.input.type === "password";
      f.input.type = on ? "text" : "password";
      show.setAttribute("aria-pressed", on ? "true" : "false");
      show.setAttribute("aria-label", on ? "Hide password" : "Show password");
      show.title = on ? "Hide password" : "Show password";
      clear(show).appendChild(icon(on ? "eyeoff" : "eye"));
    });
    var row = h("div", { "class": "pw" });
    f.wrap.insertBefore(row, f.input);
    row.appendChild(f.input);
    row.appendChild(show);
    return f;
  }

  function strength(pw) {
    if (pw.length < 10) return { pct: Math.min(30, pw.length * 3), cls: "bad", text: pw.length === 0 ? "At least 10 characters." : "Too short: " + pw.length + " of 10 characters." };
    var score = 1 + (pw.length >= 14 ? 1 : 0) + (/[a-z]/.test(pw) && /[A-Z]/.test(pw) ? 1 : 0) + (/\d/.test(pw) ? 1 : 0) + (/[^A-Za-z0-9]/.test(pw) ? 1 : 0);
    if (score <= 2) return { pct: 45, cls: "bad", text: "Weak. Add length, capitals, digits or symbols." };
    if (score === 3) return { pct: 70, cls: "warn", text: "Fair." };
    return { pct: 100, cls: "", text: "Strong." };
  }

  function viewSignup() {
    setTitle("Sign up");
    var email = field("su-email", "Email", { type: "email", autocomplete: "email", required: true, maxlength: "254" });
    var pw = passwordField("su-password", "Password", "new-password", "At least 10 characters.");
    var meter = h("div", { "class": "bar strength", "aria-hidden": "true" }, h("i"));
    pw.wrap.appendChild(meter);
    var name = field("su-name", "Name (optional)", { type: "text", autocomplete: "name", maxlength: "80" });
    var msg = msgEl();
    var submit = h("button", { "class": "btn primary", type: "submit", "aria-label": "Create account", title: "Create account" }, icon("arrow"), "Sign up");
    pw.input.addEventListener("input", function () {
      var st = strength(pw.input.value);
      pw.hint.textContent = st.text;
      meter.className = "bar strength " + st.cls;
      setStyle(meter.firstChild, "--w:" + st.pct + "%");
    });
    var form = h("form", { "class": "auth", novalidate: true },
      h("div", { "class": "mark", "aria-hidden": "true" }),
      h("h1", { text: "Create a developer account" }),
      email.wrap, pw.wrap, name.wrap, msg, submit,
      h("p", { "class": "alt" }, "Have an account? ", h("a", { href: "#/login", text: "Log in" })));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      showMsg(msg, "");
      var em = email.input.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(em)) { showMsg(msg, "That does not look like an email address."); email.input.focus(); return; }
      if (pw.input.value.length < 10) { showMsg(msg, "The password needs at least 10 characters."); pw.input.focus(); return; }
      submit.disabled = true;
      var body = { email: em, password: pw.input.value };
      if (name.input.value.trim()) body.name = name.input.value.trim();
      api("POST", "/v1/dev/signup", body).then(function (res) {
        submit.disabled = false;
        if (res.status === 201) { pw.input.value = ""; state.pendingEmail = em; go("pending"); return; }
        if (res.status === 409) return showMsg(msg, "An account with this email already exists. Log in instead.");
        showMsg(msg, errText(res, "Sign up failed"));
      });
    });
    mount(form, true);
    email.input.focus();
  }

  function viewPending() {
    setTitle("Waiting for approval");
    mount(h("div", { "class": "auth notice" },
      icon("clock", "big"),
      h("h1", { text: "Waiting for approval" }),
      h("p", { text: state.pendingEmail ? "Your account for " + state.pendingEmail + " was created." : "Your account was created." }),
      h("p", { text: "The operator of this backend must approve it first. Until then, logging in is refused. Try again later." }),
      h("a", { "class": "btn primary", href: "#/login", "aria-label": "Go to log in", title: "Log in" }, icon("arrow"), "Log in")), true);
  }

  function viewLogin() {
    setTitle("Log in");
    var email = field("li-email", "Email", { type: "email", autocomplete: "username", required: true, maxlength: "254", value: state.pendingEmail || "" });
    var pw = passwordField("li-password", "Password", "current-password");
    var msg = msgEl();
    var submit = h("button", { "class": "btn primary", type: "submit", "aria-label": "Log in", title: "Log in" }, icon("arrow"), "Log in");
    if (state.flash) { showMsg(msg, state.flash.text, state.flash.info); state.flash = null; }
    var form = h("form", { "class": "auth", novalidate: true },
      h("div", { "class": "mark", "aria-hidden": "true" }),
      h("h1", { text: "Developer log in" }),
      email.wrap, pw.wrap, msg, submit,
      h("p", { "class": "alt" }, "New here? ", h("a", { href: "#/signup", text: "Create an account" })));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      showMsg(msg, "");
      if (!email.input.value.trim() || !pw.input.value) { showMsg(msg, "Enter your email and password."); return; }
      submit.disabled = true;
      api("POST", "/v1/dev/login", { email: email.input.value.trim(), password: pw.input.value }).then(function (res) {
        submit.disabled = false;
        if (res.status === 200) {
          pw.input.value = "";
          setToken(res.data.token);
          return api("GET", "/v1/dev/me").then(function (me) {
            if (me.status !== 200) return;
            state.me = me.data;
            state.pendingEmail = "";
            go("games");
          });
        }
        var code = res.data && res.data.error;
        if (code === "pending_approval") return showMsg(msg, "Your account is waiting for the operator's approval. Try again later.", true);
        if (code === "rejected") return showMsg(msg, "This signup was not approved. Contact the operator.");
        if (code === "suspended") return showMsg(msg, "This account is suspended. Contact the operator.");
        if (res.status === 401) return showMsg(msg, "Wrong email or password.");
        showMsg(msg, errText(res, "Log in failed"));
      });
    });
    mount(form, true);
    (email.input.value ? pw.input : email.input).focus();
  }

  function viewAccount() {
    setTitle("Account");
    var box = h("div", { "class": "card" }, h("div", { "class": "skel" }));
    mount(h("div", null, h("div", { "class": "head" }, h("h1", { text: "Account" })), box));
    return api("GET", "/v1/dev/me").then(function (res) {
      if (res.status !== 200) { clear(box).appendChild(h("p", { "class": "msg", text: errText(res, "Could not load the account") })); return; }
      state.me = res.data;
      var me = res.data;
      clear(box).appendChild(h("dl", { "class": "facts" },
        h("dt", { text: "Email" }), h("dd", { text: me.email }),
        h("dt", { text: "Status" }), h("dd", null, badge(me.status)),
        h("dt", { text: "Games" }), h("dd", { text: me.games + " / " + me.maxGames }),
        h("dt", { text: "Created" }), h("dd", { text: when(me.createdAt) }),
        h("dt", { text: "Session ends" }), h("dd", { text: state.exp ? when(state.exp) : "-" })));
      box.appendChild(h("div", { "class": "row end", style: "margin-top:14px" },
        h("button", { "class": "btn", type: "button", onclick: logout, "aria-label": "Log out", title: "Log out" }, icon("out"), "Log out")));
    });
  }

  function logout() {
    dropSession();
    state.flash = { text: "You are logged out.", info: true };
    go("login");
  }

  // games list
  function viewGames(gen) {
    setTitle("My games");
    var list = h("div", { "class": "games" }, [0, 1].map(function () { return h("div", { "class": "card game" }, h("div", { "class": "skel" }), h("div", { "class": "skel" }), h("div", { "class": "skel" })); }));
    var createBox = h("div");
    var count = h("span", { "class": "pill" });
    var createBtn = h("button", { "class": "btn primary", type: "button", "aria-label": "Create game", title: "Create game", "aria-expanded": "false" }, icon("plus"), "Create game");
    createBtn.addEventListener("click", function () { toggleCreate(); });
    mount(h("div", null, h("div", { "class": "head" }, h("h1", { text: "My games" }), count, createBtn), createBox, list));

    var open = false;
    function toggleCreate(force) {
      open = force === undefined ? !open : force;
      createBtn.setAttribute("aria-expanded", open ? "true" : "false");
      clear(createBox);
      if (!open) return;
      var nm = field("cg-name", "Game name", { type: "text", required: true, maxlength: "64", autocomplete: "off" });
      var msg = msgEl();
      var go2 = h("button", { "class": "btn primary", type: "submit", "aria-label": "Create", title: "Create" }, icon("check"), "Create");
      var cancel = h("button", { "class": "btn", type: "button", "aria-label": "Cancel", title: "Cancel", onclick: function () { toggleCreate(false); createBtn.focus(); } }, icon("x"));
      var form = h("form", { "class": "card keyform", novalidate: true }, nm.wrap, go2, cancel, msg);
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var v = nm.input.value.trim();
        if (!v) return showMsg(msg, "The game needs a name.");
        go2.disabled = true;
        api("POST", "/v1/dev/games", { name: v }).then(function (res) {
          go2.disabled = false;
          if (res.status === 201) { toast("Game created"); location.hash = "#/game/" + encodeURIComponent(res.data.id); return; }
          showMsg(msg, errText(res, "Could not create the game"));
        });
      });
      form.addEventListener("keydown", function (e) { if (e.key === "Escape") { toggleCreate(false); createBtn.focus(); } });
      createBox.appendChild(form);
      nm.input.focus();
    }

    return api("GET", "/v1/dev/games").then(function (res) {
      if (gen !== renderGen) return;
      clear(list);
      if (res.status !== 200) { list.appendChild(h("div", { "class": "card empty" }, h("p", { text: errText(res, "Could not load your games") }))); return; }
      var games = res.data.games;
      if (state.me) count.textContent = games.length + " / " + state.me.maxGames;
      else count.textContent = String(games.length);
      if (!games.length) {
        list.appendChild(h("div", { "class": "card empty" }, icon("game"), h("p", { text: "No games yet. Create one to get a Game ID." })));
        return;
      }
      games.forEach(function (g) {
        list.appendChild(h("article", { "class": "card game" },
          h("div", { "class": "game-top" },
            h("h2", null, h("a", { href: "#/game/" + encodeURIComponent(g.id), text: g.name })),
            badge(g.status)),
          gameIdBox(g.id),
          usageBlock(g),
          h("div", { "class": "game-actions" },
            h("a", { "class": "btn", href: "#/game/" + encodeURIComponent(g.id), "aria-label": "Open " + g.name, title: "Keys and settings" }, icon("key"), "Keys and settings"))));
      });
    });
  }

  // game detail
  function keyState(k) {
    var t = Date.now();
    if (k.revokedAt) return { key: "revoked", text: "revoked" };
    if (k.expiresAt && k.expiresAt <= t) return { key: "expired", text: "expired" };
    if (k.expiresAt) return { key: "expiring", text: "ends in " + dur((k.expiresAt - t) / 1000) };
    return { key: "active", text: "active" };
  }

  function viewGame(id, gen) {
    setTitle("Game");
    var body = h("div", { "class": "sections" }, h("div", { "class": "card" }, h("div", { "class": "skel" }), h("div", { "class": "skel" })));
    mount(h("div", null, h("a", { "class": "crumb", href: "#/games" }, icon("back"), "My games"), body));
    var q = encodeURIComponent(id);
    return Promise.all([api("GET", "/v1/dev/games/" + q), api("GET", "/v1/dev/games/" + q + "/keys")]).then(function (r) {
      if (gen !== renderGen) return;
      if (r[0].status !== 200) {
        clear(body).appendChild(h("div", { "class": "card empty" }, icon("warn"), h("p", { text: r[0].status === 404 ? "No such game." : errText(r[0], "Could not load the game") })));
        return;
      }
      var game = r[0].data;
      setTitle(game.name);
      var keys = r[1].status === 200 ? r[1].data.keys : [];
      renderGame(body, game, keys, gen);
    });
  }

  function renderGame(body, game, keys, gen) {
    var q = encodeURIComponent(game.id);
    var keysCard = h("div", { "class": "card" });
    var snipsCard = h("div", { "class": "card" });

    function reloadKeys() {
      return api("GET", "/v1/dev/games/" + q + "/keys").then(function (res) {
        if (gen !== renderGen || res.status !== 200) return;
        keys = res.data.keys;
        drawKeys();
        drawSnips();
      });
    }

    function drawKeys() {
      clear(keysCard);
      keysCard.appendChild(h("h3", null, icon("key"), "Keys"));
      keysCard.appendChild(h("ul", { "class": "kinds" },
        h("li", null, h("b", { text: "Server key" }), " - secret. Only on the dedicated server."),
        h("li", null, h("b", { text: "Build key" }), " - public identifier shipped in the game. Optional."),
        h("li", null, h("b", { text: "Dev key" }), " - secret. For tools that publish achievements.")));
      if (!keys.length) {
        keysCard.appendChild(h("div", { "class": "empty" }, icon("key"), h("p", { text: "No keys yet." })));
      } else {
        var rows = keys.map(function (k) {
          var st = keyState(k);
          var inactive = st.key === "revoked" || st.key === "expired";
          return h("tr", { "class": "trow" },
            h("td", { "class": "keyname", "data-l": "Name", text: k.name }),
            h("td", { "data-l": "Kind" }, h("span", { "class": "kind " + k.kind, text: k.kind })),
            h("td", { "class": "sub", "data-l": "Prefix", text: k.prefix + "..." }),
            h("td", { "class": "nowrap", "data-l": "Created", text: when(k.createdAt) }),
            h("td", { "class": "nowrap", "data-l": "Last used", text: ago(k.lastUsedAt) }),
            h("td", { "data-l": "State" }, h("span", { "class": "state " + st.key }, h("i"), st.text)),
            h("td", { "data-l": "Actions" }, h("div", { "class": "row" },
              inactive ? null : iconBtn("refresh", "Rotate " + k.name, { onclick: function () { rotate(k); } }),
              st.key === "revoked" ? null : iconBtn("trash", "Revoke " + k.name, { cls: "danger", onclick: function () { revoke(k); } }))));
        });
        keysCard.appendChild(h("div", { "class": "scroll" }, h("table", { "class": "table compact stack" },
          h("thead", null, h("tr", null, ["Name", "Kind", "Prefix", "Created", "Last used", "State", ""].map(function (c) { return h("th", { text: c }); }))),
          h("tbody", null, rows))));
      }
      // create form
      var nm = field("ck-name", "Name", { type: "text", maxlength: "64", required: true, autocomplete: "off", placeholder: "eu-1" });
      var kind = h("select", { id: "ck-kind", "aria-label": "Key kind" }, [["server", "Server key"], ["build", "Build key"], ["dev", "Dev key"]].map(function (o) { return h("option", { value: o[0], text: o[1] }); }));
      var msg = msgEl();
      var add = h("button", { "class": "btn primary", type: "submit", "aria-label": "Create key", title: "Create key" }, icon("plus"), "Create key");
      var form = h("form", { "class": "keyform", novalidate: true }, nm.wrap, h("div", { "class": "fld" }, h("label", { "for": "ck-kind", text: "Kind" }), kind), add);
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var v = nm.input.value.trim();
        if (!v) { showMsg(msg, "Give the key a name."); nm.input.focus(); return; }
        add.disabled = true;
        api("POST", "/v1/dev/games/" + q + "/keys", { kind: kind.value, name: v }).then(function (res) {
          add.disabled = false;
          if (res.status === 201) { showSecret(res.data, false); res.data = null; return reloadKeys(); }
          showMsg(msg, errText(res, "Could not create the key"));
        });
      });
      keysCard.appendChild(form);
      keysCard.appendChild(msg);
    }

    function rotate(k) {
      ask({
        title: "Rotate " + k.name, okIcon: "refresh", okLabel: "Rotate",
        text: "A new " + k.kind + " key is created. The old one keeps working for the overlap you choose, so servers can be restarted one by one.",
        select: { label: "Old key keeps working for", options: [["3600", "1 hour"], ["0", "No overlap (stops now)"], ["86400", "24 hours"], ["604800", "7 days"]] }
      }).then(function (r) {
        if (!r) return;
        api("POST", "/v1/dev/games/" + q + "/keys/" + encodeURIComponent(k.id) + "/rotate", { overlapSeconds: parseInt(r.value, 10) }).then(function (res) {
          if (res.status === 201) { showSecret(res.data, true); res.data = null; reloadKeys(); return; }
          toast(errText(res, "Could not rotate the key"));
        });
      });
    }

    function revoke(k) {
      ask({ title: "Revoke " + k.name, danger: true, okIcon: "trash", okLabel: "Revoke", text: "Anything using this key stops working at once. This cannot be undone." }).then(function (r) {
        if (!r) return;
        api("DELETE", "/v1/dev/games/" + q + "/keys/" + encodeURIComponent(k.id)).then(function (res) {
          if (res.status === 200) { toast("Key revoked"); reloadKeys(); return; }
          toast(errText(res, "Could not revoke the key"));
        });
      });
    }

    function snippet(title, text, note) {
      var pre = h("pre", { "class": "code", tabindex: "0", "aria-label": title }, text);
      return h("div", { "class": "snip" },
        h("div", { "class": "snip-head" }, h("h4", { text: title }), copyBtn(function () { return text; }, "Copy " + title)),
        note ? h("p", { "class": "muted small", text: note, style: "margin:0" }) : null,
        pre);
    }

    function drawSnips() {
      clear(snipsCard);
      var origin = location.origin;
      var relayHost = location.hostname;
      var build = keys.filter(function (k) { return k.kind === "build" && !k.revokedAt && !(k.expiresAt && k.expiresAt <= Date.now()); })[0];
      var buildPh = build ? "<paste build key, starts oss_bld_" + build.prefix + ">" : "";
      var unreal = "Backend Url: " + origin + "\nGame Id:     " + game.id + "\nBuild Key:    " + (build ? buildPh : "(leave empty: this game has no build key)");
      var server = [
        "$env:OSSWASM_SERVER_KEY = \"<paste server key>\"",
        ".\\Packaged\\WindowsServer\\<Project>Server.exe -log -port=7777 `",
        "  -WasmOssBackendUrl=" + origin + " `",
        "  -WasmOssGameId=" + game.id + " `"
      ].concat(build ? ["  -WasmOssBuildKey=" + buildPh + " `"] : [], [
        "  -WasmOssPublicAddress=<your public host>:7777",
        "Remove-Item Env:OSSWASM_SERVER_KEY"
      ]).join("\n");
      var relay = "-WebRelay=" + relayHost + ":443/g/" + game.id;
      var dev = ".\\scripts\\publish-achievements.ps1 -DevKey \"<paste dev key>\" -GameId " + game.id + " -Url " + origin;
      snipsCard.appendChild(h("h3", null, icon("copy"), "Settings to copy"));
      snipsCard.appendChild(h("div", { "class": "snips" },
        snippet("Unreal Project Settings (Plugins > OSS WASM)", unreal, "The Game ID and build key are public; they ship in the game."),
        snippet("Start a dedicated server (PowerShell)", server, "Paste the server key from the Keys section above; it is never filled in for you."),
        snippet("Web relay for browser clients", relay, "Port 443 assumes this backend is served over https; use your public port otherwise."),
        snippet("Publish achievements (optional)", dev)));
    }

    var detail = h("div", { "class": "card game" },
      h("div", { "class": "game-top" }, h("h2", { text: game.name }), badge(game.status)),
      gameIdBox(game.id));

    // data section
    var pid = field("dp-id", "Player ID", { type: "text", autocomplete: "off", spellcheck: "false", placeholder: "player id (UUID)" });
    var pmsg = msgEl();
    var pbtn = h("button", { "class": "btn danger", type: "submit", "aria-label": "Delete player data", title: "Delete player data" }, icon("trash"), "Delete player data");
    var pform = h("form", { "class": "dz-row", novalidate: true }, pid.wrap, pbtn);
    pform.addEventListener("submit", function (e) {
      e.preventDefault();
      showMsg(pmsg, "");
      var v = pid.input.value.trim();
      if (!UUID.test(v)) { showMsg(pmsg, "A player ID looks like 123e4567-e89b-12d3-a456-426614174000."); pid.input.focus(); return; }
      ask({ title: "Delete player data", danger: true, okIcon: "trash", okLabel: "Delete", text: "All data of player " + v + " in this game (scores, saves, achievements) is deleted. This cannot be undone." }).then(function (r) {
        if (!r) return;
        api("DELETE", "/v1/dev/games/" + q + "/players/" + encodeURIComponent(v)).then(function (res) {
          if (res.status === 200) { pid.input.value = ""; toast("Player data deleted"); return; }
          showMsg(pmsg, res.status === 404 ? "No such player in this game." : errText(res, "Could not delete"));
        });
      });
    });
    var delGame = h("button", { "class": "btn fill-bad", type: "button", "aria-label": "Delete game", title: "Delete game" }, icon("trash"), "Delete game");
    delGame.addEventListener("click", function () {
      ask({ title: "Delete " + game.name, danger: true, okIcon: "trash", okLabel: "Delete game", expect: game.id,
        text: "The game and ALL of its data (players, saves, scores, achievements, keys, servers) is deleted for good. Game ID: " + game.id }).then(function (r) {
        if (!r) return;
        api("DELETE", "/v1/dev/games/" + q, { confirm: game.id }).then(function (res) {
          if (res.status === 200) { toast("Game deleted"); go("games"); return; }
          toast(errText(res, "Could not delete the game"));
        });
      });
    });
    var dataCard = h("div", { "class": "card danger" },
      h("h3", null, icon("warn"), "Data"),
      h("div", { "class": "dz" },
        h("div", null, h("p", { "class": "muted small", text: "Remove one player's data (for example on a privacy request)." }), pform, pmsg),
        h("div", { "class": "row center" }, h("span", { "class": "muted small", text: "Delete this game and everything in it.", style: "flex:1" }), delGame)));

    var usageCard = h("div", { "class": "card" }, h("h3", null, icon("server"), "Usage"), usageBlock(game));

    clear(body);
    body.appendChild(detail);
    body.appendChild(usageCard);
    body.appendChild(keysCard);
    body.appendChild(snipsCard);
    body.appendChild(dataCard);
    drawKeys();
    drawSnips();
  }

  // ---- theme and accent (same keys as the dashboard) --------------------------------------------------
  function initTheme() {
    var root = document.documentElement;
    var menu = $("#accent-menu"), btn = $("#accent-btn");
    function mark() {
      var cur = root.getAttribute("data-accent");
      Array.prototype.forEach.call(menu.children, function (li) { li.setAttribute("aria-selected", li.getAttribute("data-accent") === cur ? "true" : "false"); });
    }
    function toggleMenu(open) { menu.hidden = !open; btn.setAttribute("aria-expanded", open ? "true" : "false"); }
    function pick(li) {
      var a = li.getAttribute("data-accent");
      root.setAttribute("data-accent", a);
      try { localStorage.setItem("oss.accent", a); } catch (e) { /* ignore */ }
      mark(); toggleMenu(false); btn.focus();
    }
    btn.addEventListener("click", function (e) { e.stopPropagation(); toggleMenu(menu.hidden); if (!menu.hidden) menu.firstElementChild.focus(); });
    menu.addEventListener("click", function (e) { var li = e.target.closest("li"); if (li) pick(li); });
    menu.addEventListener("keydown", function (e) {
      var li = e.target.closest("li");
      if (!li) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(li); }
      else if (e.key === "ArrowDown" && li.nextElementSibling) { e.preventDefault(); li.nextElementSibling.focus(); }
      else if (e.key === "ArrowUp" && li.previousElementSibling) { e.preventDefault(); li.previousElementSibling.focus(); }
      else if (e.key === "Escape") { toggleMenu(false); btn.focus(); }
    });
    document.addEventListener("click", function () { toggleMenu(false); });
    $("#theme-btn").addEventListener("click", function () {
      var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
      root.setAttribute("data-theme", next);
      try { localStorage.setItem("oss.theme", next); } catch (e) { /* ignore */ }
    });
    mark();
  }

  // ---- boot --------------------------------------------------------------------------------------------
  function boot() {
    fetch("/v1/dev/info", { cache: "no-store", credentials: "omit" }).then(function (r) {
      if (!r.ok) throw new Error("info " + r.status);
      return r.json();
    }).then(function (info) {
      state.info = info;
      if (info.hosted && !state.token) {
        var saved = null;
        try { saved = sessionStorage.getItem(TOKEN_KEY); } catch (e) { saved = null; }
        if (saved) setToken(saved);
      }
      if (state.token && !expired()) {
        return api("GET", "/v1/dev/me").then(function (res) { if (res.status === 200) state.me = res.data; });
      }
      if (state.token) dropSession();
    }).then(route, viewLoadError);
  }

  $("#logout-btn").addEventListener("click", logout);
  window.addEventListener("hashchange", route);
  setInterval(function () { if (expired()) endSession("Your session ended. Log in again.", true); }, 30000);
  initTheme();
  boot();
})();
