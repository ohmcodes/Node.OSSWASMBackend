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
    out: "M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5M15 8l4 4-4 4M19 12H9",
    users: "M16 20v-1a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v1M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM21 20v-1a4 4 0 0 0-3-3.9M16 4.2a3.5 3.5 0 0 1 0 6.6",
    grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
    list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
    ban: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8",
    pause: "M8 5v14M16 5v14",
    play: "M7 4l13 8-13 8z"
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
    liveStop();
    if (!state.info) return;
    if (!state.info.hosted) { chrome(); return viewSelfHosted(); }
    if (expired()) { endSession("Your session ended. Log in again.", true); return; }
    var parts = location.hash.replace(/^#\/?/, "").split("/");
    var name = parts[0] || "";
    var open = { login: 1, signup: 1, pending: 1, reset: 1 };
    if (!state.token && !open[name]) return go("login");
    if (state.token && (name === "" || open[name])) return go("games");
    if (name !== "game") cur = null;
    chrome();
    var done = function () { if (gen === renderGen) { var v = $("#view"); v.focus({ preventScroll: true }); } };
    var p;
    if (name === "signup") p = viewSignup();
    else if (name === "pending") p = viewPending();
    else if (name === "login") p = viewLogin();
    else if (name === "reset") p = viewReset();
    else if (name === "games") p = viewGames(gen);
    else if (name === "game" && parts[1]) {
      var gtab = parts[2];
      if (!gtab) { gtab = rememberedTab(); history.replaceState(null, "", "#/game/" + parts[1] + "/" + gtab); }
      p = viewGame(decodeURIComponent(parts[1]), gtab, gen);
    }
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
    var hintEl = hint === undefined ? null : h("div", { "class": "hint", id: id + "-hint" }, hint);
    if (hintEl) input.setAttribute("aria-describedby", id + "-hint");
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
      if (o.reason) {
        input = h("input", { id: "confirm-input", type: "text", autocomplete: "off", maxlength: "200", placeholder: "Reason (optional)" });
        form.appendChild(h("div", { "class": "fld" }, h("label", { "for": "confirm-input", text: "Reason (optional, kept in the audit log)" }), input));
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
    var f = field(id, label, { type: "password", autocomplete: autocomplete, required: true, spellcheck: "false", maxlength: "200" }, withHint);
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
      h("p", { "class": "alt" }, "By creating an account you agree to the ",
        h("a", { href: "/terms/", target: "_blank", rel: "noopener", text: "terms of service" }), " and ",
        h("a", { href: "/privacy/", target: "_blank", rel: "noopener", text: "privacy policy" }), "."),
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
      h("p", { "class": "alt" }, h("a", { href: "#/reset", text: "Forgot password?" })),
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
    mount(h("div", { "class": "sections" }, h("div", { "class": "head" }, h("h1", { text: "Account" })), box, passwordCard()));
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

  /** Strength meter wired to a password field (same rules as sign up). */
  function strengthMeter(pw) {
    var meter = h("div", { "class": "bar strength", "aria-hidden": "true" }, h("i"));
    pw.wrap.appendChild(meter);
    pw.input.addEventListener("input", function () {
      var st = strength(pw.input.value);
      pw.hint.textContent = st.text;
      meter.className = "bar strength " + st.cls;
      setStyle(meter.firstChild, "--w:" + st.pct + "%");
    });
  }

  function passwordCard() {
    var cur0 = passwordField("cp-current", "Current password", "current-password");
    var nw = passwordField("cp-new", "New password", "new-password", "At least 10 characters.");
    strengthMeter(nw);
    var again = passwordField("cp-again", "Repeat the new password", "new-password");
    var msg = msgEl();
    var submit = h("button", { "class": "btn primary", type: "submit", "aria-label": "Change password", title: "Change password" }, icon("check"), "Change password");
    var form = h("form", { "class": "pwform", novalidate: true }, cur0.wrap, nw.wrap, again.wrap, msg, submit);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      showMsg(msg, "");
      if (!cur0.input.value) { showMsg(msg, "Enter your current password."); cur0.input.focus(); return; }
      if (nw.input.value.length < 10) { showMsg(msg, "The new password needs at least 10 characters."); nw.input.focus(); return; }
      if (nw.input.value !== again.input.value) { showMsg(msg, "The two new passwords are different."); again.input.focus(); return; }
      submit.disabled = true;
      api("POST", "/v1/dev/password", { currentPassword: cur0.input.value, newPassword: nw.input.value }).then(function (res) {
        submit.disabled = false;
        if (res.status === 200 && res.data.token) {
          setToken(res.data.token); // every other session ended; this one carries on with the new token
          cur0.input.value = ""; nw.input.value = ""; again.input.value = "";
          showMsg(msg, "Password changed. Other sessions were signed out.", true);
          msg.className = "msg ok";
          toast("Password changed");
          return;
        }
        if (res.data && res.data.error === "wrong_password") { showMsg(msg, "The current password is wrong."); cur0.input.focus(); return; }
        showMsg(msg, errText(res, "Could not change the password"));
      });
    });
    return h("div", { "class": "card" }, h("h3", null, icon("key"), "Change password"), form);
  }

  function viewReset() {
    setTitle("Reset password");
    var email = field("rs-email", "Email", { type: "email", autocomplete: "username", required: true, maxlength: "254", value: state.pendingEmail || "" });
    var code = field("rs-code", "Reset code", { type: "text", autocomplete: "off", required: true, spellcheck: "false", maxlength: "64", placeholder: "ABCD-EFGH-JKLM-NPQR" });
    var pw = passwordField("rs-password", "New password", "new-password", "At least 10 characters.");
    strengthMeter(pw);
    var msg = msgEl();
    var submit = h("button", { "class": "btn primary", type: "submit", "aria-label": "Set new password", title: "Set new password" }, icon("check"), "Set new password");
    var form = h("form", { "class": "auth", novalidate: true },
      h("div", { "class": "mark", "aria-hidden": "true" }),
      h("h1", { text: "Reset your password" }),
      h("p", { "class": "lead", text: "There is no email service. Ask the operator of this backend to generate a reset code for your account; they send it to you. The code works once and is valid for 1 hour." }),
      email.wrap, code.wrap, pw.wrap, msg, submit,
      h("p", { "class": "alt" }, h("a", { href: "#/login", text: "Back to log in" })));
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      showMsg(msg, "");
      var em = email.input.value.trim();
      if (!em || !code.input.value.trim()) { showMsg(msg, "Enter your email and the reset code."); return; }
      if (pw.input.value.length < 10) { showMsg(msg, "The password needs at least 10 characters."); pw.input.focus(); return; }
      submit.disabled = true;
      api("POST", "/v1/dev/password-reset", { email: em, code: code.input.value.trim(), newPassword: pw.input.value }).then(function (res) {
        submit.disabled = false;
        if (res.status === 200) {
          pw.input.value = ""; code.input.value = "";
          state.pendingEmail = em;
          state.flash = { text: "Password changed. Log in with the new password.", info: true };
          go("login");
          return;
        }
        if (res.status === 400) return showMsg(msg, "That reset code is not valid or has expired. Ask the operator for a new one.");
        if (res.status === 429) return showMsg(msg, "Too many attempts. Wait 15 minutes and try again.");
        showMsg(msg, errText(res, "Could not reset the password"));
      });
    });
    mount(form, true);
    (email.input.value ? code.input : email.input).focus();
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
            h("a", { "class": "btn", href: "#/game/" + encodeURIComponent(g.id), "aria-label": "Open " + g.name, title: "Manage game" }, icon("grid"), "Manage game"))));
      });
    });
  }

  // ---- live refresh (servers / clients / overview) ------------------------------------------------------------------
  var LIVE_MS = 10000;
  var live = { timer: 0, paused: false, busy: false, last: 0, load: null, label: null, pauseBtn: null };

  function liveStop() {
    if (live.timer) clearInterval(live.timer);
    live.timer = 0; live.load = null; live.label = null; live.pauseBtn = null; live.busy = false;
  }
  function liveRefresh() {
    if (!live.load || live.busy) return Promise.resolve();
    live.busy = true;
    var mine = live.load;
    return Promise.resolve(mine()).then(function () {
      if (live.load !== mine) return;
      live.busy = false; live.last = Date.now(); liveLabel();
    }, function () { if (live.load === mine) live.busy = false; });
  }
  function liveLabel() {
    if (!live.label) return;
    var sec = live.last ? Math.max(0, Math.round((Date.now() - live.last) / 1000)) : 0;
    live.label.textContent = !live.last ? "Loading..." : live.paused ? "Paused. Updated " + dur(sec) + " ago" : "Updated " + dur(sec) + " ago";
  }
  /** Starts the 10 s refresh for the open tab and returns its bar (updated label, pause and refresh buttons). */
  function liveStart(load) {
    liveStop();
    live.load = load;
    var label = h("span", { "class": "live-label muted small", text: "Loading..." });
    var dot = h("span", { "class": "live" + (live.paused ? " off" : ""), "aria-hidden": "true" });
    var pause = h("button", { "class": "btn sm", type: "button", "aria-pressed": live.paused ? "true" : "false", "aria-label": live.paused ? "Resume auto refresh" : "Pause auto refresh", title: live.paused ? "Resume auto refresh" : "Pause auto refresh" }, icon(live.paused ? "play" : "pause"));
    pause.addEventListener("click", function () {
      live.paused = !live.paused;
      pause.setAttribute("aria-pressed", live.paused ? "true" : "false");
      var t = live.paused ? "Resume auto refresh" : "Pause auto refresh";
      pause.setAttribute("aria-label", t); pause.title = t;
      clear(pause).appendChild(icon(live.paused ? "play" : "pause"));
      dot.className = "live" + (live.paused ? " off" : "");
      liveLabel();
    });
    var now = iconBtn("refresh", "Refresh now", { onclick: function () { liveRefresh(); } });
    live.label = label; live.pauseBtn = pause;
    live.timer = setInterval(function () {
      liveLabel();
      if (!live.paused && !document.hidden && Date.now() - live.last >= LIVE_MS) liveRefresh();
    }, 1000);
    liveRefresh();
    return h("div", { "class": "livebar" }, dot, label, h("span", { "class": "grow" }), pause, now);
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && live.load && !live.paused && Date.now() - live.last >= LIVE_MS) liveRefresh();
  });

  // ---- paged table helper (shared dashboard table.js) ---------------------------------------------------------------------
  function emptyBox(iconName, text) { return h("div", { "class": "empty" }, icon(iconName), h("p", { text: text })); }
  function loadingBox() { return h("div", { "class": "empty loading" }, icon("clock"), h("p", { text: "Loading..." })); }
  function pageQs(q, extra) {
    var p = ["limit=" + q.limit, "offset=" + q.offset];
    if (q.sort) p.push("sort=" + encodeURIComponent(q.sort), "dir=" + q.dir);
    for (var k in extra || {}) if (extra[k] !== "" && extra[k] !== null && extra[k] !== undefined && extra[k] !== false) p.push(k + "=" + encodeURIComponent(extra[k]));
    return "?" + p.join("&");
  }
  /** Reload that keeps the box height and horizontal scroll, so a refresh does not make the page jump. */
  function stableReload(table) {
    var wrap = table.el, sc = wrap.querySelector(".scroll");
    var left = sc ? sc.scrollLeft : 0;
    setStyle(wrap, "min-height:" + wrap.offsetHeight + "px");
    return table.reload().then(function () {
      var sc2 = wrap.querySelector(".scroll");
      if (sc2) sc2.scrollLeft = left;
      wrap.style.removeProperty("min-height");
    });
  }
  function idCell(id) {
    return h("span", { "class": "idcell" }, h("code", { title: id, text: id.slice(0, 8) }), copyBtn(function () { return id; }, "Copy ID " + id));
  }
  function th(label, key, extra) { var c = { key: key, label: label, sort: !!key }; for (var k in extra || {}) c[k] = extra[k]; return c; }

  // ---- game manager --------------------------------------------------------------------------------------------------------
  var TABS = [
    ["overview", "Overview", "grid"], ["players", "Players", "users"], ["servers", "Servers", "server"], ["clients", "Clients", "plug"],
    ["hosting", "Hosting", "server"], ["keys", "Keys", "key"], ["audit", "Audit", "list"], ["danger", "Danger zone", "warn"]
  ];
  var TAB_KEY = "oss.portal.tab";
  var cur = null; // the mounted game view: {id, root, show(tab)}

  function rememberedTab() {
    var t = null;
    try { t = localStorage.getItem(TAB_KEY); } catch (e) { t = null; }
    return TABS.some(function (x) { return x[0] === t; }) ? t : "overview";
  }
  function keyState(k) {
    var t = Date.now();
    if (k.revokedAt) return { key: "revoked", text: "revoked", order: 3 };
    if (k.expiresAt && k.expiresAt <= t) return { key: "expired", text: "expired", order: 2 };
    if (k.expiresAt) return { key: "expiring", text: "ends in " + dur((k.expiresAt - t) / 1000), order: 1 };
    return { key: "active", text: "active", order: 0 };
  }

  function viewGame(id, tab, gen) {
    setTitle("Game");
    if (cur && cur.id === id && cur.root.isConnected) { cur.show(tab); return Promise.resolve(); }
    cur = null;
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
      cur = renderGame(body, game, r[1].status === 200 ? r[1].data.keys : [], tab);
    });
  }

  function renderGame(body, game, initialKeys, firstTab) {
    var q = encodeURIComponent(game.id);
    var base = "/v1/dev/games/" + q;
    var keys = initialKeys;
    var panel = h("div", { "class": "panel", role: "tabpanel", tabindex: "-1" });
    var tabsEl = h("div", { "class": "gtabs", role: "tablist", "aria-label": "Game manager" });
    var tabBtns = {};
    var current = "";

    var head = h("div", { "class": "card game" },
      h("div", { "class": "game-top" }, h("h2", { text: game.name }), badge(game.status)),
      gameIdBox(game.id));

    TABS.forEach(function (t) {
      var b = h("button", { "class": "gtab" + (t[0] === "danger" ? " bad" : ""), type: "button", role: "tab", id: "tab-" + t[0], "aria-selected": "false", tabindex: "-1", "aria-label": t[1], title: t[1] },
        icon(t[2]), h("span", { text: t[1] }));
      b.addEventListener("click", function () { location.hash = "#/game/" + q + "/" + t[0]; });
      b.addEventListener("keydown", function (e) {
        var i = TABS.map(function (x) { return x[0]; }).indexOf(t[0]), n = -1;
        if (e.key === "ArrowRight") n = (i + 1) % TABS.length;
        else if (e.key === "ArrowLeft") n = (i + TABS.length - 1) % TABS.length;
        else if (e.key === "Home") n = 0;
        else if (e.key === "End") n = TABS.length - 1;
        if (n < 0) return;
        e.preventDefault();
        tabBtns[TABS[n][0]].focus();
        location.hash = "#/game/" + q + "/" + TABS[n][0];
      });
      tabBtns[t[0]] = b;
      tabsEl.appendChild(b);
    });

    function errorBox(el) { return function (err) { showMsg(el, "Could not load: " + (err && err.message ? err.message : "error")); }; }
    function failMsg(msgBox, res, what) { showMsg(msgBox, res.status === 200 ? "" : errText(res, what)); }

    // ---- Overview ----
    function tabOverview() {
      var msg = msgEl();
      var cards = {};
      function kpi(key, label, ic) {
        var value = h("div", { "class": "value", text: "-" }), sub = h("div", { "class": "sub muted small", text: " " });
        cards[key] = { value: value, sub: sub };
        return h("div", { "class": "card kpi" }, h("div", { "class": "label" }, icon(ic), label), value, sub);
      }
      var grid = h("div", { "class": "grid kpis" },
        kpi("players", "Players", "users"), kpi("servers", "Live servers", "server"), kpi("relay", "Relay clients now", "plug"),
        kpi("saves", "Save data", "copy"), kpi("ach", "Achievements", "check"), kpi("boards", "Leaderboards", "list"));
      var quotaBox = h("div", { "class": "usage" }, [0, 1, 2, 3].map(function () { return h("div", { "class": "skel" }); }));
      var topBox = h("div", { "class": "tops" });
      var lower = h("div", { "class": "grid cols" },
        h("div", { "class": "card" }, h("h3", null, icon("warn"), "Quota usage"), quotaBox),
        h("div", { "class": "card" }, h("h3", null, icon("list"), "Top leaderboards"), topBox));
      var bar = liveStart(function () {
        return api("GET", base + "/overview").then(function (res) {
          if (res.status !== 200) { showMsg(msg, errText(res, "Could not load the overview")); return; }
          showMsg(msg, "");
          var o = res.data;
          cards.players.value.textContent = num(o.players.total);
          cards.players.sub.textContent = "+" + num(o.players.new24h) + " new, " + num(o.players.seen24h) + " seen in 24 h, " + num(o.players.online5m) + " online" + (o.players.banned ? ", " + num(o.players.banned) + " banned" : "");
          cards.servers.value.textContent = num(o.servers.live) + " / " + num(o.servers.registered);
          cards.servers.sub.textContent = num(o.servers.playersOnServers) + " players on live servers";
          cards.relay.value.textContent = num(o.relay.clientsNow);
          cards.relay.sub.textContent = "browser sessions right now";
          cards.saves.value.textContent = bytes(o.saves.bytes);
          cards.saves.sub.textContent = num(o.saves.slots) + " slots, " + num(o.saves.players) + " players";
          cards.ach.value.textContent = num(o.achievements.unlocked) + " / " + num(o.achievements.defined);
          cards.ach.sub.textContent = "unlocked / defined";
          cards.boards.value.textContent = num(o.leaderboards.boards);
          cards.boards.sub.textContent = num(o.leaderboards.entries) + " entries";
          clear(quotaBox);
          quotaBox.appendChild(usageBar("Players", o.usage.players, o.quotas.maxPlayers, num));
          quotaBox.appendChild(usageBar("Servers", o.usage.servers, o.quotas.maxServers, num));
          quotaBox.appendChild(usageBar("Save data", o.usage.saveBytes, o.quotas.maxSaveBytesTotal, bytes));
          quotaBox.appendChild(usageBar("Requests this minute", o.usage.requestsThisMinute, o.quotas.requestsPerMinute, num));
          quotaBox.appendChild(h("div", { "class": "u-top" }, h("span", { text: "Requests today" }), h("b", { text: num(o.usage.requestsToday) })));
          clear(topBox);
          if (!o.leaderboards.top.length) topBox.appendChild(h("p", { "class": "muted small", text: "No scores yet." }));
          o.leaderboards.top.forEach(function (b) { topBox.appendChild(h("div", { "class": "u-top" }, h("span", { text: b.board }), h("b", { text: num(b.entries) + " entries" }))); });
        });
      });
      var pageOn = h("input", { type: "checkbox", id: "lb-page" });
      var pageLink = h("a", { target: "_blank", rel: "noopener" });
      var pageText = h("p", { "class": "muted small" });
      function drawPage(res) {
        if (res.status !== 200) { showMsg(msg, errText(res, "Could not load the leaderboard page setting")); return; }
        pageOn.checked = res.data.enabled;
        pageLink.href = pageLink.textContent = res.data.url;
        pageText.textContent = res.data.enabled ? "Anyone with this link sees player names and scores:" : "Off: players cannot open the page.";
        pageLink.hidden = !res.data.enabled;
      }
      pageOn.addEventListener("change", function () { api("PUT", base + "/leaderboard-page", { enabled: pageOn.checked }).then(drawPage); });
      api("GET", base + "/leaderboard-page").then(drawPage);
      var pageCard = h("div", { "class": "card" }, h("h3", null, icon("list"), "Public leaderboard page"),
        h("label", { "class": "check" }, pageOn, " Let players view the leaderboards on the web"), pageText, pageLink);
      return [bar, msg, grid, lower, pageCard];
    }

    // ---- Players ----
    function tabPlayers() {
      var msg = msgEl();
      var filter = { search: "", banned: false };
      var table = OSSTable.create({
        id: "portal-players", defaultSort: { key: "lastSeenAt", dir: "desc" }, compact: true,
        empty: function () { return emptyBox("users", filter.search || filter.banned ? "No player matches." : "No players yet."); },
        loading: loadingBox,
        rowClass: function (p) { return p.banned ? "banned" : ""; },
        load: function (qy) {
          return api("GET", base + "/players" + pageQs(qy, { search: filter.search, banned: filter.banned })).then(function (res) {
            if (res.status !== 200) { showMsg(msg, errText(res, "Could not load players")); return { rows: [], total: 0 }; }
            showMsg(msg, "");
            return { rows: res.data.items, total: res.data.total };
          });
        },
        onError: errorBox(msg),
        columns: [
          th("Name", "displayName", { render: function (p) { return h("span", { "class": "keyname" }, p.displayName || "-", p.banned ? h("span", { "class": "badge revoked", text: "banned", style: "margin-left:6px" }) : null); } }),
          th("ID", null, { render: function (p) { return idCell(p.id); } }),
          th("Created", "createdAt", { className: "nowrap", render: function (p) { return when(p.createdAt); } }),
          th("Last seen", "lastSeenAt", { className: "nowrap", render: function (p) { return ago(p.lastSeenAt); } }),
          th("Online", null, { render: function (p) { return h("span", { "class": "state " + (p.online ? "active" : "idle") }, h("i"), p.online ? "online" : "offline"); } }),
          th("Providers", null, { render: function (p) { return p.providers.length ? p.providers.join(", ") : "guest"; } }),
          th("Saves", "saveSlots", { className: "num", render: function (p) { return num(p.saveSlots); } }),
          th("Scores", "scores", { className: "num", render: function (p) { return num(p.scores); } }),
          th("Achiev.", "achievements", { className: "num", title: "Achievements unlocked", render: function (p) { return num(p.achievementsUnlocked); } }),
          th("", null, { render: function (p) {
            return h("div", { "class": "row" },
              p.banned ? iconBtn("check", "Unban " + (p.displayName || p.id), { cls: "ok", onclick: function () { setBan(p, false); } })
                       : iconBtn("ban", "Ban " + (p.displayName || p.id), { cls: "danger", onclick: function () { setBan(p, true); } }),
              iconBtn("trash", "Delete data of " + (p.displayName || p.id), { cls: "danger", onclick: function () { delPlayer(p); } }));
          } })
        ]
      });
      function setBan(p, ban) {
        ask({
          title: (ban ? "Ban " : "Unban ") + (p.displayName || p.id), danger: ban, okIcon: ban ? "ban" : "check", okLabel: ban ? "Ban" : "Unban",
          text: ban ? "This player can no longer log in and the access token they hold stops working at once. Their data stays and the ban can be lifted." : "The player can log in again.",
          reason: true
        }).then(function (r) {
          if (!r) return;
          var body = r.value ? { reason: r.value } : {};
          api("POST", base + "/players/" + encodeURIComponent(p.id) + "/" + (ban ? "ban" : "unban"), body).then(function (res) {
            if (res.status === 200) { toast(ban ? "Player banned" : "Player unbanned"); stableReload(table); return; }
            showMsg(msg, errText(res, "Could not change the ban"));
          });
        });
      }
      function delPlayer(p) {
        ask({ title: "Delete player data", danger: true, okIcon: "trash", okLabel: "Delete", text: "All data of player " + (p.displayName || "") + " (" + p.id + ") in this game (scores, saves, achievements) is deleted. This cannot be undone." }).then(function (r) {
          if (!r) return;
          api("DELETE", base + "/players/" + encodeURIComponent(p.id)).then(function (res) {
            if (res.status === 200) { toast("Player data deleted"); stableReload(table); return; }
            showMsg(msg, errText(res, "Could not delete"));
          });
        });
      }
      var search = h("input", { type: "search", "aria-label": "Search players by name or ID", placeholder: "Search name or ID", maxlength: "64", autocomplete: "off" });
      var timer = 0;
      search.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(function () { filter.search = search.value.trim(); table.reset(); }, 300); });
      var chip = h("button", { "class": "chip", type: "button", "aria-pressed": "false" }, "Banned only");
      chip.addEventListener("click", function () { filter.banned = !filter.banned; chip.setAttribute("aria-pressed", filter.banned ? "true" : "false"); table.reset(); });
      table.reload();
      return [h("div", { "class": "toolbar" }, search, chip, iconBtn("refresh", "Refresh", { onclick: function () { stableReload(table); } })), msg, table.el];
    }

    // ---- Servers ----
    function tabServers() {
      var msg = msgEl();
      var table = OSSTable.create({
        id: "portal-servers", defaultSort: { key: "lastHeartbeat", dir: "desc" }, compact: true,
        empty: function () { return emptyBox("server", "No servers registered. Start a dedicated server with a server key."); },
        loading: loadingBox,
        load: function (qy) {
          return api("GET", base + "/servers" + pageQs(qy)).then(function (res) {
            if (res.status !== 200) { showMsg(msg, errText(res, "Could not load servers")); return { rows: [], total: 0 }; }
            showMsg(msg, "");
            return { rows: res.data.items, total: res.data.total };
          });
        },
        onError: errorBox(msg),
        columns: [
          th("Name", "name", { render: function (v) { return h("span", { "class": "keyname", text: v.name }); } }),
          th("Status", "status", { render: function (v) { return h("span", { "class": "badge " + (v.status === "live" ? "active" : "expired"), text: v.status }); } }),
          th("Players", "players", { className: "num", render: function (v) { return v.players + " / " + v.maxPlayers; } }),
          th("Map", "map", { render: function (v) { return v.map || "-"; } }),
          th("Mode", "mode", { render: function (v) { return v.mode || "-"; } }),
          th("Version", "version", { render: function (v) { return v.version || "-"; } }),
          th("Region", "region", { render: function (v) { return v.region || "-"; } }),
          th("Connect URL", null, { render: function (v) { return h("code", { "class": "url", text: v.connectUrl }); } }),
          th("Heartbeat", "lastHeartbeat", { className: "nowrap", render: function (v) { return dur(v.heartbeatAgeSeconds) + " ago"; } }),
          th("Key", null, { render: function (v) { return v.keyName || "-"; } }),
          th("", null, { render: function (v) { return iconBtn("trash", "Remove server " + v.name, { cls: "danger", onclick: function () { removeServer(v); } }); } })
        ]
      });
      function removeServer(v) {
        ask({ title: "Remove " + v.name, danger: true, okIcon: "trash", okLabel: "Remove", text: "The server is removed from the list and browser players relayed to it are disconnected. A running server registers again on its next start." }).then(function (r) {
          if (!r) return;
          api("POST", base + "/servers/" + encodeURIComponent(v.id) + "/remove").then(function (res) {
            if (res.status === 200) { toast("Server removed"); stableReload(table); return; }
            showMsg(msg, errText(res, "Could not remove the server"));
          });
        });
      }
      var bar = liveStart(function () { return stableReload(table); });
      return [bar, msg, table.el];
    }

    // ---- Clients ----
    function tabClients() {
      var msg = msgEl();
      var table = OSSTable.create({
        id: "portal-clients", defaultSort: { key: "since", dir: "desc" }, compact: true,
        empty: function () { return emptyBox("plug", "No browser clients are connected through the relay right now."); },
        loading: loadingBox,
        load: function (qy) {
          return api("GET", base + "/clients" + pageQs(qy)).then(function (res) {
            if (res.status !== 200) { showMsg(msg, errText(res, "Could not load clients")); return { rows: [], total: 0 }; }
            showMsg(msg, "");
            return { rows: res.data.items, total: res.data.total };
          });
        },
        onError: errorBox(msg),
        columns: [
          th("IP", "ip", { render: function (c) { return h("code", { text: c.ip }); } }),
          th("Origin", null, { render: function (c) { return c.origin || "-"; } }),
          th("Target", null, { render: function (c) { return c.target; } }),
          th("Server", null, { render: function (c) { return c.serverName || "-"; } }),
          th("Connected", "since", { className: "nowrap", render: function (c) { return dur((Date.now() - c.since) / 1000); } }),
          th("Up", "bytesUp", { className: "num", render: function (c) { return bytes(c.bytesUp); } }),
          th("Down", "bytesDown", { className: "num", render: function (c) { return bytes(c.bytesDown); } })
        ]
      });
      var bar = liveStart(function () { return stableReload(table); });
      return [bar, msg, table.el];
    }

    // ---- Hosting (own or managed servers) ----
    function tabHosting() {
      var msg = msgEl();
      var info = h("p", { "class": "muted small" });
      var mode = h("select", { id: "host-mode" },
        h("option", { value: "own", text: "Own servers (you run and expose them)" }),
        h("option", { value: "managed", text: "Managed servers (players press Create game)" }));
      var platform = h("select", { id: "host-platform" }, h("option", { value: "linux", text: "Linux" }), h("option", { value: "windows", text: "Windows" }));
      var platformPicked = false;
      platform.addEventListener("change", function () { platformPicked = true; });
      var file = h("input", { id: "host-file", type: "file", accept: ".zip,.tar.gz,.tgz" });
      var send = h("button", { "class": "btn primary", type: "submit" }, icon("plus"), "Upload build");
      var progress = h("p", { "class": "muted small", role: "status" });
      var builds = h("div");
      var auto = h("pre", { "class": "small" });
      var buildArgs = h("input", { id: "host-build-args", type: "text", maxlength: "1000", spellcheck: "false" });
      var buildArgsTyped = false;
      buildArgs.addEventListener("input", function () { buildArgsTyped = true; });
      var rooms = OSSRooms.panel({ base: base, call: api });
      var idle = h("input", { id: "host-idle", type: "number", min: "10", max: "86400", step: "10" });
      var chunkBytes = 50 * 1024 * 1024, uploading = false;
      var launch = h("input", { id: "host-args", type: "text", maxlength: "1000", spellcheck: "false", placeholder: "none" });
      launch.addEventListener("change", function () {
        api("PUT", base + "/hosting", { launchArgs: launch.value.trim() || null }).then(function (res) {
          if (res.status === 200) { toast("Saved"); showMsg(msg, ""); } else showMsg(msg, errText(res, "Could not save"));
          load();
        });
      });

      var form = h("form", { "class": "keyform", novalidate: true },
        h("div", { "class": "fld" }, h("label", { "for": "host-platform", text: "Runner's operating system" }), platform),
        h("div", { "class": "fld" }, h("label", { "for": "host-file", text: "Server build (.zip or .tar.gz, replaces the current one)" }), file),
        h("div", { "class": "fld" }, h("label", { "for": "host-build-args", text: "Additional launch parameters for this build (optional)" }), buildArgs), send);

      idle.addEventListener("change", function () {
        api("PUT", base + "/hosting", { idleSeconds: idle.value ? Number(idle.value) : null }).then(function (res) {
          if (res.status === 200) toast("Saved"); else showMsg(msg, errText(res, "Could not save"));
          load();
        });
      });

      mode.addEventListener("change", function () {
        api("PUT", base + "/hosting", { serverMode: mode.value }).then(function (res) {
          if (res.status === 200) toast("Saved"); else showMsg(msg, errText(res, "Could not save"));
          load();
        });
      });

      function putChunk(url, blob) {
        return fetch(url, { method: "PUT", headers: { authorization: "Bearer " + state.token, "content-type": "application/octet-stream" }, body: blob, credentials: "omit" })
          .then(function (res) { if (!res.ok) throw new Error("Upload failed (" + res.status + ")"); });
      }
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var f = file.files[0];
        if (!f) { showMsg(msg, "Choose a .zip or .tar.gz file."); return; }
        showMsg(msg, ""); send.disabled = true; uploading = true;
        function done(text) { send.disabled = false; uploading = false; progress.textContent = ""; showMsg(msg, text || ""); load(); }
        api("POST", base + "/builds", { platform: platform.value, size: f.size, launchArgs: buildArgs.value.trim() || null }).then(function (res) {
          if (res.status !== 201) { done(errText(res, "Could not start the upload")); return; }
          var url = base + "/builds/" + res.data.buildId;
          var chain = Promise.resolve();
          for (var at = 0; at < f.size; at += chunkBytes) {
            (function (offset) {
              chain = chain.then(function () {
                progress.textContent = "Uploading " + bytes(offset) + " of " + bytes(f.size) + "...";
                return putChunk(url + "/data?offset=" + offset, f.slice(offset, offset + chunkBytes));
              });
            })(at);
          }
          chain.then(function () { return api("POST", url + "/complete"); }).then(function (r) {
            if (r.status !== 200) { done(errText(r, "Could not finish the upload")); return; }
            toast("Build uploaded"); form.reset(); buildArgsTyped = false; done();
          }, function (err) { done(err.message); });
        });
      });

      function removeBuild(b) {
        ask({ title: "Delete build", danger: true, okIcon: "trash", okLabel: "Delete", text: "The " + b.platform + " build uploaded " + when(b.createdAt) + " is deleted." }).then(function (r) {
          if (!r) return;
          api("DELETE", base + "/builds/" + encodeURIComponent(b.id)).then(function (res) {
            if (res.status !== 200) showMsg(msg, errText(res, "Could not delete"));
            load();
          });
        });
      }

      function buildRow(b, inherited) {
        var args = h("input", { type: "text", maxlength: "1000", spellcheck: "false", value: b.launchArgs || "", placeholder: inherited || "none", "aria-label": "Additional launch parameters of the " + b.platform + " build uploaded " + when(b.createdAt) });
        args.value = b.launchArgs || "";
        args.addEventListener("change", function () {
          api("PATCH", base + "/builds/" + encodeURIComponent(b.id), { launchArgs: args.value.trim() || null }).then(function (res) {
            if (res.status === 200) { toast("Saved"); showMsg(msg, ""); args.blur(); load(); } else showMsg(msg, errText(res, "Could not save"));
          });
        });
        return h("div", null,
          h("div", { "class": "u-top" }, h("span", { text: b.platform + ", " + bytes(b.size) + ", " + when(b.createdAt) + (b.status === "ready" ? "" : " (unfinished)") }),
            iconBtn("trash", "Delete build", { cls: "danger", onclick: function () { removeBuild(b); } })),
          h("div", { "class": "fld" }, h("label", { text: "Additional launch parameters of this build" }), args));
      }

      function load() {
        return api("GET", base + "/hosting").then(function (res) {
          if (res.status !== 200) { showMsg(msg, errText(res, "Could not load hosting")); return; }
          var d = res.data;
          chunkBytes = d.chunkBytes;
          mode.value = d.serverMode;
          mode.disabled = !d.managedAllowed;
          if (!uploading) send.disabled = !d.managedAllowed;
          info.textContent = !d.managedAllowed ? "Managed servers need the operator's permission for this game. Ask them to enable it."
            : !d.managedAvailable ? "This backend has no runner key set, so managed servers are off."
              : d.runnerOnline ? "A server runner is online for this game." : "No server runner is online for this game yet (upload a build for its platform).";
          var inherited = d.launchArgs || d.backendLaunchArgs;
          auto.textContent = d.automaticArgs.join("\n");
          buildArgs.placeholder = inherited || "none";
          // A new upload starts from what the newest build used, until the developer types something else.
          if (!buildArgsTyped) buildArgs.value = (d.builds[0] && d.builds[0].launchArgs) || "";
          // The page refreshes itself: never replace a field someone is typing in.
          if (!builds.contains(document.activeElement)) {
            clear(builds);
            if (!d.builds.length) builds.appendChild(h("p", { "class": "muted small", text: "No build uploaded." }));
            d.builds.forEach(function (b) { builds.appendChild(buildRow(b, inherited)); });
          }
          if (!platformPicked && d.runnerPlatforms.length) platform.value = d.runnerPlatforms[0];
          if (document.activeElement !== idle) idle.value = d.idleSeconds === null ? "" : d.idleSeconds;
          idle.placeholder = String(d.defaultIdleSeconds);
          if (document.activeElement !== launch) launch.value = d.launchArgs || "";
          launch.placeholder = d.backendLaunchArgs || "none";
          rooms.load();
        });
      }
      var bar = liveStart(load);
      return [bar, msg,
        h("div", { "class": "card" }, h("h3", null, icon("server"), "Server mode"), h("div", { "class": "fld" }, h("label", { "for": "host-mode", text: "How this game gets servers" }), mode), info,
          h("div", { "class": "fld" }, h("label", { "for": "host-idle", text: "Close a player's server after it has been empty for (seconds)" }), idle),
          h("div", { "class": "fld" }, h("label", { "for": "host-args", text: "Default launch parameters (used when the newest build has none of its own)" }), launch)),
        h("div", { "class": "card" }, h("h3", null, icon("plus"), "Server build"),
          h("p", { "class": "muted small", text: "Zip the packaged server folder (or tar -czf server.tar.gz -C <folder> .). The runner runs it, not the backend: a Docker runner needs a Linux server build, a runner on a Windows PC needs a Windows one." }),
          h("p", { "class": "muted small", text: "The runner sets these on every server. They cannot be changed; the server key is passed to the server privately, one per room." }), auto,
          form, progress, builds),
        h("div", { "class": "card" }, h("h3", null, icon("game"), "Game servers"), rooms.el)];
    }

    // ---- Keys ----
    function tabKeys() {
      var msg = msgEl();
      var keysCard = h("div", { "class": "card" });
      var snipsCard = h("div", { "class": "card" });
      var table = OSSTable.create({
        id: "portal-keys", defaultSort: { key: "createdAt", dir: "asc" }, compact: true,
        empty: function () { return emptyBox("key", "No keys yet."); },
        columns: [
          th("Name", "name", { render: function (k) { return h("span", { "class": "keyname", text: k.name }); } }),
          th("Kind", "kind", { render: function (k) { return h("span", { "class": "kind " + k.kind, text: k.kind }); } }),
          th("Prefix", null, { render: function (k) { return h("span", { "class": "sub", text: k.prefix + "..." }); } }),
          th("Created", "createdAt", { className: "nowrap", render: function (k) { return when(k.createdAt); } }),
          th("Last used", "lastUsedAt", { className: "nowrap", render: function (k) { return ago(k.lastUsedAt); } }),
          th("State", "state", { sort: function (k) { return keyState(k).order; }, render: function (k) { var st = keyState(k); return h("span", { "class": "badge " + st.key, text: st.text }); } }),
          th("", null, { render: function (k) {
            var st = keyState(k), inactive = st.key === "revoked" || st.key === "expired";
            return h("div", { "class": "row" },
              inactive ? null : iconBtn("refresh", "Rotate " + k.name, { onclick: function () { rotate(k); } }),
              st.key === "revoked" ? null : iconBtn("x", "Revoke " + k.name, { cls: "danger", onclick: function () { revoke(k); } }),
              iconBtn("trash", "Delete " + k.name + " permanently", { cls: "danger", onclick: function () { remove(k); } }));
          } })
        ]
      });
      // The table helper sorts by the column key; "state" has no field, the column's sort function is used.
      function reloadKeys() {
        return api("GET", base + "/keys").then(function (res) {
          if (res.status !== 200) return;
          keys = res.data.keys;
          table.setRows(keys);
          drawSnips();
        });
      }
      function rotate(k) {
        ask({
          title: "Rotate " + k.name, okIcon: "refresh", okLabel: "Rotate",
          text: "A new " + k.kind + " key is created. The old one keeps working for the overlap you choose, so servers can be restarted one by one.",
          select: { label: "Old key keeps working for", options: [["3600", "1 hour"], ["0", "No overlap (stops now)"], ["86400", "24 hours"], ["604800", "7 days"]] }
        }).then(function (r) {
          if (!r) return;
          api("POST", base + "/keys/" + encodeURIComponent(k.id) + "/rotate", { overlapSeconds: parseInt(r.value, 10) }).then(function (res) {
            if (res.status === 201) { showSecret(res.data, true); res.data = null; reloadKeys(); return; }
            toast(errText(res, "Could not rotate the key"));
          });
        });
      }
      function revoke(k) {
        ask({ title: "Revoke " + k.name, danger: true, okIcon: "x", okLabel: "Revoke", text: "Anything using this key stops working at once. The key stays in the list as revoked. You can delete it for good afterwards." }).then(function (r) {
          if (!r) return;
          api("DELETE", base + "/keys/" + encodeURIComponent(k.id)).then(function (res) {
            if (res.status === 200) { toast("Key revoked"); reloadKeys(); return; }
            toast(errText(res, "Could not revoke the key"));
          });
        });
      }
      function activeBuilds() { return keys.filter(function (k) { var s = keyState(k).key; return k.kind === "build" && (s === "active" || s === "expiring"); }); }
      function remove(k) {
        var text = "The key \"" + k.name + "\" (" + k.prefix + "...) is deleted for good and cannot be brought back. This cannot be undone.";
        if (k.kind === "server") text += " Servers registered with this key stop (their heartbeats are refused) and their registrations are removed from the list.";
        else if (k.kind === "build") text += activeBuilds().length === 1 && activeBuilds()[0].id === k.id
          ? " This is the last active build key: the game will no longer require a build key, so game builds without one work again."
          : " Game builds that ship this key stop working.";
        else text += " Tools that use this dev key can no longer publish achievements.";
        ask({ title: "Delete key permanently", danger: true, okIcon: "trash", okLabel: "Delete permanently", text: text }).then(function (r) {
          if (!r) return;
          api("DELETE", base + "/keys/" + encodeURIComponent(k.id) + "?permanent=true").then(function (res) {
            if (res.status === 200) {
              toast("Key deleted" + (res.data.serversRemoved ? ", " + res.data.serversRemoved + " server(s) removed" : ""));
              reloadKeys();
              return;
            }
            toast(errText(res, "Could not delete the key"));
          });
        });
      }

      // create form
      var nm = field("ck-name", "Name", { type: "text", maxlength: "64", required: true, autocomplete: "off", placeholder: "eu-1" });
      var kind = h("select", { id: "ck-kind" }, [["server", "Server key"], ["build", "Build key"], ["dev", "Dev key"]].map(function (o) { return h("option", { value: o[0], text: o[1] }); }));
      var cmsg = msgEl();
      var add = h("button", { "class": "btn primary", type: "submit", "aria-label": "Create key", title: "Create key" }, icon("plus"), "Create key");
      var form = h("form", { "class": "keyform", novalidate: true }, nm.wrap, h("div", { "class": "fld" }, h("label", { "for": "ck-kind", text: "Kind" }), kind), add);
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var v = nm.input.value.trim();
        if (!v) { showMsg(cmsg, "Give the key a name."); nm.input.focus(); return; }
        add.disabled = true;
        api("POST", base + "/keys", { kind: kind.value, name: v }).then(function (res) {
          add.disabled = false;
          if (res.status === 201) { nm.input.value = ""; showMsg(cmsg, ""); showSecret(res.data, false); res.data = null; return reloadKeys(); }
          showMsg(cmsg, errText(res, "Could not create the key"));
        });
      });
      keysCard.appendChild(h("h3", null, icon("key"), "Keys"));
      keysCard.appendChild(h("ul", { "class": "kinds" },
        h("li", null, h("b", { text: "Server key" }), " - secret. Only on the dedicated server."),
        h("li", null, h("b", { text: "Build key" }), " - public identifier shipped in the game. Optional."),
        h("li", null, h("b", { text: "Dev key" }), " - secret. For tools that publish achievements.")));
      keysCard.appendChild(table.el);
      keysCard.appendChild(form);
      keysCard.appendChild(cmsg);

      function snippet(title, text, note) {
        return h("div", { "class": "snip" },
          h("div", { "class": "snip-head" }, h("h4", { text: title }), copyBtn(function () { return text; }, "Copy " + title)),
          note ? h("p", { "class": "muted small", text: note, style: "margin:0" }) : null,
          h("pre", { "class": "code", tabindex: "0", "aria-label": title }, text));
      }
      function drawSnips() {
        clear(snipsCard);
        var origin = location.origin;
        var build = activeBuilds()[0];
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
        snipsCard.appendChild(h("h3", null, icon("copy"), "Settings to copy"));
        snipsCard.appendChild(h("div", { "class": "snips" },
          snippet("Unreal Project Settings (Plugins > OSS WASM)", unreal, "The Game ID and build key are public; they ship in the game."),
          snippet("Start a dedicated server (PowerShell)", server, "Paste the server key from the Keys table above; it is never filled in for you."),
          snippet("Web relay for browser clients", "-WebRelay=" + location.hostname + ":443/g/" + game.id, "Port 443 assumes this backend is served over https; use your public port otherwise."),
          snippet("Publish achievements (optional)", ".\\scripts\\publish-achievements.ps1 -DevKey \"<paste dev key>\" -GameId " + game.id + " -Url " + origin)));
      }
      table.setRows(keys);
      drawSnips();
      return [msg, keysCard, snipsCard];
    }

    // ---- Audit ----
    function tabAudit() {
      var msg = msgEl();
      var filter = { q: "", range: "all" };
      var table = OSSTable.create({
        id: "portal-audit", defaultSort: { key: "at", dir: "desc" }, compact: true,
        empty: function () { return emptyBox("list", "No audit entries for this filter."); },
        loading: loadingBox,
        load: function (qy) {
          return api("GET", base + "/audit" + pageQs(qy, { q: filter.q, range: filter.range === "all" ? "" : filter.range })).then(function (res) {
            if (res.status !== 200) { showMsg(msg, errText(res, "Could not load the audit log")); return { rows: [], total: 0 }; }
            showMsg(msg, "");
            return { rows: res.data.items, total: res.data.total };
          });
        },
        onError: errorBox(msg),
        columns: [
          th("Time", "at", { className: "nowrap", render: function (a) { return when(a.at); } }),
          th("Actor", "actor", { render: function (a) { return h("span", { "class": "sub", text: a.actor === "admin" ? "operator" : a.actor.indexOf("dev:") === 0 ? "developer" : a.actor }); } }),
          th("Action", "action", { render: function (a) { return h("code", { text: a.action }); } }),
          th("Target", "target", { render: function (a) { return h("span", { "class": "sub", text: a.target || "-" }); } }),
          th("Detail", null, { className: "clip", render: function (a) { var t = a.detail && Object.keys(a.detail).length ? JSON.stringify(a.detail) : ""; return h("span", { "class": "sub", title: t, text: t || "-" }); } })
        ]
      });
      var search = h("input", { type: "search", "aria-label": "Search the audit log", placeholder: "Search", maxlength: "64", autocomplete: "off" });
      var timer = 0;
      search.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(function () { filter.q = search.value.trim(); table.reset(); }, 300); });
      var range = h("select", { "aria-label": "Time range", title: "Time range" }, [["all", "All time"], ["1h", "Last hour"], ["24h", "Last 24 hours"], ["7d", "Last 7 days"]].map(function (o) { return h("option", { value: o[0], text: o[1] }); }));
      range.addEventListener("change", function () { filter.range = range.value; table.reset(); });
      table.reload();
      return [h("div", { "class": "toolbar" }, search, range, iconBtn("refresh", "Refresh", { onclick: function () { stableReload(table); } })), msg, table.el];
    }

    // ---- Danger zone ----
    function tabDanger() {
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
          api("DELETE", base + "/players/" + encodeURIComponent(v)).then(function (res) {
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
            if (res.status === 200) { toast("Game deleted"); cur = null; go("games"); return; }
            toast(errText(res, "Could not delete the game"));
          });
        });
      });
      return [h("div", { "class": "card danger" },
        h("h3", null, icon("warn"), "Danger zone"),
        h("div", { "class": "dz" },
          h("div", null, h("p", { "class": "muted small", text: "Remove one player's data by ID (for example on a privacy request). You can also do this per row in Players." }), pform, pmsg),
          h("div", { "class": "row center wrapit" }, h("span", { "class": "muted small grow", text: "Delete this game and everything in it. You type the Game ID to confirm." }), delGame)))];
    }

    var builders = { overview: tabOverview, players: tabPlayers, servers: tabServers, clients: tabClients, hosting: tabHosting, keys: tabKeys, audit: tabAudit, danger: tabDanger };

    function show(tab) {
      if (!builders[tab]) tab = "overview";
      liveStop();
      current = tab;
      try { localStorage.setItem(TAB_KEY, tab); } catch (e) { /* ignore */ }
      Object.keys(tabBtns).forEach(function (k) {
        var on = k === tab;
        tabBtns[k].setAttribute("aria-selected", on ? "true" : "false");
        tabBtns[k].tabIndex = on ? 0 : -1;
      });
      panel.setAttribute("aria-labelledby", "tab-" + tab);
      clear(panel);
      builders[tab]().forEach(function (n) { panel.appendChild(n); });
      setTitle(game.name + " - " + tab);
    }

    clear(body);
    body.appendChild(head);
    body.appendChild(tabsEl);
    body.appendChild(panel);
    show(firstTab);
    return { id: game.id, root: body, show: show, tab: function () { return current; } };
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
