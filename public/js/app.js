/* OSS WASM admin dashboard. No dependencies except the bundled qrcode.js (used once, for 2FA enrollment).
   Every value from the API is written with textContent, never as markup. */
(function () {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  var TOKEN_KEY = "oss.token";
  var POLL_MS = 5000;

  // ---- tiny DOM helpers ------------------------------------------------------------------------
  function $(sel, root) { return (root || document).querySelector(sel); }
  // The page's CSP forbids style="..." attributes, so declarations are applied through the CSSOM instead.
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
    server: "M3 4h18v6H3zM3 14h18v6H3zM7 7h.01M7 17h.01",
    users: "M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.4c2.2.7 3.5 2.6 3.5 5.6",
    cpu: "M6 6h12v12H6zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4",
    mem: "M3 8h18v8H3zM7 8v8M11 8v8M15 8v8M19 8v8M5 16v3M19 16v3",
    net: "M7 17V7M7 7l-3 3M7 7l3 3M17 7v10M17 17l-3-3M17 17l3-3",
    req: "M13 2L4 14h7l-1 8 9-12h-7z",
    trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
    chevron: "M9 6l6 6-6 6",
    copy: "M9 9h11v11H9zM5 15V4h11",
    check: "M5 12.5l4.5 4.5L19 7",
    x: "M6 6l12 12M18 6L6 18",
    arrow: "M5 12h14M13 6l6 6-6 6",
    disk: "M4 7c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
    box: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5",
    pulse: "M3 12h4l3-8 4 16 3-8h4",
    plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
    inbox: "M3 13l3-8h12l3 8M3 13v6h18v-6M3 13h5l1 2h6l1-2h5",
    code: "M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16",
    pause: "M8 5v14M16 5v14",
    play: "M7 4l13 8-13 8z",
    edit: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
    refresh: "M20 11a8 8 0 1 0-2 5.5M20 4v7h-7",
    list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
    game: "M6 8h12a4 4 0 0 1 4 4v2a3 3 0 0 1-5 2l-1-1H8l-1 1a3 3 0 0 1-5-2v-2a4 4 0 0 1 4-4zM7 10.5v3M5.5 12h3M16 11.5h.01M18 13h.01",
    shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"
  };
  function icon(name) { return s("svg", { "class": "ic", viewBox: "0 0 24 24" }, s("path", { d: ICONS[name] })); }

  // ---- formatting -------------------------------------------------------------------------------
  function bytes(n) {
    if (n === null || n === undefined) return "-";
    var u = ["B", "KB", "MB", "GB", "TB"], i = 0, v = Math.abs(n);
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return (i === 0 ? v.toFixed(0) : v.toFixed(v >= 100 ? 0 : 1)) + " " + u[i];
  }
  function dur(sec) {
    sec = Math.max(0, Math.floor(sec));
    var d = Math.floor(sec / 86400), hr = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return d + "d " + hr + "h";
    if (hr) return hr + "h " + m + "m";
    if (m) return m + "m " + (sec % 60) + "s";
    return sec + "s";
  }
  function ago(ms, now) { return dur(((now || Date.now()) - ms) / 1000); }
  function pct(n) { return n === null || n === undefined ? "-" : (n >= 10 ? n.toFixed(0) : n.toFixed(1)) + "%"; }
  function num(n) { return n === null || n === undefined ? "-" : Number(n).toLocaleString(); }
  function host(url) { try { return new URL(url).host; } catch (e) { return url || ""; } }
  function level(p) { return p >= 90 ? "bad" : p >= 75 ? "warn" : ""; }

  // ---- charts (plain SVG) -----------------------------------------------------------------------
  function pathFor(values, max, w, hgt) {
    if (values.length < 2) return { line: "", area: "" };
    var step = w / (values.length - 1), pts = [];
    for (var i = 0; i < values.length; i++) {
      var v = values[i] === null || values[i] === undefined ? 0 : values[i];
      pts.push([i * step, hgt - Math.min(1, v / (max || 1)) * (hgt - 4) - 2]);
    }
    var line = "M" + pts.map(function (p) { return p[0].toFixed(1) + " " + p[1].toFixed(1); }).join("L");
    return { line: line, area: line + "L" + w + " " + hgt + "L0 " + hgt + "Z" };
  }
  function spark(values, max) {
    var w = 200, hh = 38, p = pathFor(values, max || Math.max.apply(null, values.concat([1])), w, hh);
    return s("svg", { "class": "spark s1", viewBox: "0 0 " + w + " " + hh, preserveAspectRatio: "none" },
      s("path", { "class": "area", d: p.area }), s("path", { "class": "line", d: p.line }));
  }
  function chart(series, fixedMax) {
    var w = 600, hh = 150;
    var all = [1];
    series.forEach(function (x) { all = all.concat(x.values); });
    var max = fixedMax || Math.max.apply(null, all) * 1.15;
    var svg = s("svg", { "class": "chart", viewBox: "0 0 " + w + " " + hh, preserveAspectRatio: "none" });
    [0.25, 0.5, 0.75].forEach(function (f) {
      svg.appendChild(s("line", { "class": "grid-line", x1: 0, x2: w, y1: hh * f, y2: hh * f, "vector-effect": "non-scaling-stroke" }));
    });
    series.forEach(function (x, i) {
      var p = pathFor(x.values, max, w, hh), g = s("g", { "class": x.cls });
      if (i === 0) g.appendChild(s("path", { "class": "area", d: p.area }));
      g.appendChild(s("path", { "class": "line", d: p.line }));
      svg.appendChild(g);
    });
    return svg;
  }
  function legend(items) {
    return h("div", { "class": "legend" }, items.map(function (it) {
      return h("span", { "class": it.cls }, h("i", { style: "background:var(--line)" }), it.text);
    }));
  }
  function gauge(label, value, text) {
    var p = value === null || value === undefined ? 0 : Math.max(0, Math.min(100, value)), C = 251.3;
    return h("div", { "class": "gauge", title: label },
      s("svg", { viewBox: "0 0 100 100" },
        s("circle", { "class": "track", cx: 50, cy: 50, r: 40 }),
        s("circle", { "class": "fill " + level(p), cx: 50, cy: 50, r: 40, "stroke-dasharray": (p * C / 100).toFixed(1) + " " + C })),
      h("b", { text: value === null || value === undefined ? "-" : text }),
      h("span", { text: label }));
  }
  function bar(p) { return h("div", { "class": "bar " + level(p) }, h("i", { style: "width:" + Math.max(0, Math.min(100, p)).toFixed(1) + "%" })); }
  function card(ic, title) {
    return h.apply(null, ["section", { "class": "card" }, h("h3", {}, icon(ic), title)].concat(Array.prototype.slice.call(arguments, 2)));
  }
  function facts(rows) {
    var dl = h("dl", { "class": "facts" });
    rows.forEach(function (r) { dl.appendChild(h("dt", { text: r[0] })); dl.appendChild(h("dd", { text: String(r[1]) })); });
    return dl;
  }
  function empty(ic, text) { return h("div", { "class": "empty" }, icon(ic), text ? h("div", { text: text }) : null); }

  // ---- state ------------------------------------------------------------------------------------
  var token = null;
  var data = null;           // last /overview
  var samples = [];          // metric samples (10 s apart)
  var view = "overview";
  var expanded = {};         // server id -> true
  var filter = "all";
  var query = "";
  var timer = null;
  var busy = false;
  var again = false;         // a refresh was requested while one was running
  var gameFilter = "";       // hosted mode: narrow Overview / Servers / Clients to one game
  var DEV_KEYS = { developers: "devs", games: "games", audit: "audit" };
  var dev = {                // hosted mode: Developers view
    sub: "developers", status: "pending", limit: 100, gameQuery: "",
    devs: null, games: null, audit: null, defaults: null,
    loading: false, error: "", pending: 0, seq: 0
  };

  // ---- api --------------------------------------------------------------------------------------
  function api(path, opts) {
    opts = opts || {};
    var headers = { Accept: "application/json" };
    var bearer = opts.token === undefined ? token : opts.token;
    if (bearer) headers.Authorization = "Bearer " + bearer;
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(path, {
      method: opts.method || "GET", headers: headers, cache: "no-store",
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var json = null;
        try { json = text ? JSON.parse(text) : null; } catch (e) { /* not json */ }
        if (!res.ok) {
          var err = new Error((json && json.message) || res.statusText || "Error");
          err.status = res.status; err.code = json && json.error;
          throw err;
        }
        return json;
      });
    });
  }

  // ---- theme controls ---------------------------------------------------------------------------
  function remember(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } }
  function setupTheme() {
    var root = document.documentElement;
    $("#theme-btn").addEventListener("click", function () {
      var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
      root.setAttribute("data-theme", next); remember("oss.theme", next);
    });
    var dd = $("#accent-dd"), btn = $("#accent-btn"), menu = $("#accent-menu");
    function mark() {
      var cur = root.getAttribute("data-accent");
      Array.prototype.forEach.call(menu.children, function (li) { li.setAttribute("aria-selected", li.dataset.accent === cur ? "true" : "false"); });
    }
    function close() { menu.hidden = true; btn.setAttribute("aria-expanded", "false"); }
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      menu.hidden = !menu.hidden; btn.setAttribute("aria-expanded", String(!menu.hidden)); mark();
    });
    menu.addEventListener("click", function (e) {
      var li = e.target.closest("li"); if (!li) return;
      root.setAttribute("data-accent", li.dataset.accent); remember("oss.accent", li.dataset.accent); mark(); close();
    });
    document.addEventListener("click", function (e) { if (!dd.contains(e.target)) close(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
  }

  // ---- sign in ----------------------------------------------------------------------------------
  var loginForm = $("#login-form");

  function loginShell(children, onSubmit) {
    clear(loginForm);
    loginForm.appendChild(h("div", { "class": "mark", "aria-hidden": "true" }));
    children.forEach(function (c) { loginForm.appendChild(c); });
    var msg = h("p", { "class": "login-msg", role: "alert" });
    loginForm.appendChild(msg);
    loginForm.onsubmit = function (e) {
      e.preventDefault();
      msg.textContent = "";
      var submit = $("button[type=submit]", loginForm);
      submit.disabled = true;
      Promise.resolve().then(function () { return onSubmit(msg); }).catch(function (err) {
        msg.textContent = err && err.message ? err.message : "Failed";
      }).then(function () { submit.disabled = false; });
    };
    var first = $("input", loginForm); if (first) first.focus();
    return msg;
  }
  function submitBtn(name) {
    return h("button", { "class": "btn primary", type: "submit", "aria-label": "Continue", title: "Continue" }, icon(name || "arrow"));
  }
  function showLogin() {
    stopPolling();
    $("#app").hidden = true; $("#login").hidden = false;
    var input = h("input", { type: "password", placeholder: "Admin key", "aria-label": "Admin key", autocomplete: "off", spellcheck: "false", required: true });
    var msg = loginShell([input, submitBtn()], function () {
      return api("/v1/admin/login", { method: "POST", body: { key: input.value }, token: null }).then(function (r) {
        input.value = "";
        if (r.step === "enroll") return showEnroll(r.enrollToken);
        return showCode(r.challenge);
      });
    });
    return msg;
  }
  function showCode(challenge) {
    var input = h("input", { "class": "code", type: "text", inputmode: "numeric", placeholder: "000000", "aria-label": "Authenticator code", autocomplete: "one-time-code", maxlength: 16, required: true });
    loginShell([input, submitBtn("check"), h("p", { "class": "login-note", text: "Authenticator code or a recovery code" })], function () {
      return api("/v1/admin/verify", { method: "POST", body: { code: input.value }, token: challenge }).then(function (r) {
        startSession(r.token);
      }).catch(function (err) {
        if (err.status === 401 && err.code !== "bad_code") showLogin(); // challenge expired
        throw err;
      });
    });
  }
  function showEnroll(enrollToken) {
    var holder = h("div", { "class": "login-note", text: "..." });
    var input = h("input", { "class": "code", type: "text", inputmode: "numeric", placeholder: "000000", "aria-label": "Authenticator code", autocomplete: "one-time-code", maxlength: 7, required: true });
    var secretText = "";
    var secretCode = h("code");
    var copyBtn = h("button", { "class": "btn sm", type: "button", title: "Copy", "aria-label": "Copy key", onclick: function () { copy(secretText); } }, icon("copy"));
    var secretRow = h("div", { "class": "secret", hidden: true }, secretCode, copyBtn);
    loginShell([holder, secretRow, input, submitBtn("check"),
      h("p", { "class": "login-note", text: "Scan with an authenticator app, then enter the code" })], function () {
      return api("/v1/admin/2fa/enable", { method: "POST", body: { code: input.value }, token: enrollToken }).then(function (r) {
        showRecovery(r);
      }).catch(function (err) {
        if (err.status === 401 && err.code !== "bad_code") showLogin();
        throw err;
      });
    });
    api("/v1/admin/2fa/setup", { token: enrollToken }).then(function (r) {
      secretText = r.secret;
      holder.className = "qr"; holder.textContent = ""; holder.appendChild(qrSvg(r.uri));
      secretCode.textContent = r.secret.replace(/(.{4})/g, "$1 ").trim();
      secretRow.hidden = false;
    }).catch(function (err) { holder.textContent = err.message; });
  }
  function showRecovery(r) {
    var grid = h("div", { "class": "codes" }, r.recoveryCodes.map(function (c) { return h("code", { text: c }); }));
    var copyAll = h("button", { "class": "btn", type: "button", onclick: function () { copy(r.recoveryCodes.join("\n")); }, title: "Copy", "aria-label": "Copy codes" }, icon("copy"));
    clear(loginForm);
    loginForm.appendChild(h("div", { "class": "mark", "aria-hidden": "true" }));
    loginForm.appendChild(h("p", { "class": "login-note", text: "Recovery codes. Each works once. Shown only now: store them safely." }));
    loginForm.appendChild(grid);
    loginForm.appendChild(h("div", { "class": "row" }, copyAll));
    loginForm.appendChild(h("button", { "class": "btn primary", type: "submit", "aria-label": "Done", title: "Done" }, icon("check")));
    loginForm.onsubmit = function (e) { e.preventDefault(); startSession(r.token); };
  }
  function qrSvg(text) {
    var qr = window.qrcode(0, "M"); qr.addData(text); qr.make();
    var n = qr.getModuleCount(), d = "";
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (qr.isDark(y, x)) d += "M" + x + " " + y + "h1v1h-1z";
    return s("svg", { viewBox: "0 0 " + n + " " + n, "shape-rendering": "crispEdges", role: "img", "aria-label": "QR code" }, s("path", { d: d, fill: "#000" }));
  }
  function copy(text) {
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {});
  }

  function startSession(t) {
    token = t;
    try { sessionStorage.setItem(TOKEN_KEY, t); } catch (e) { /* ignore */ }
    $("#login").hidden = true; $("#app").hidden = false;
    data = null; samples = [];
    gameFilter = ""; dev.devs = dev.games = dev.audit = null; dev.pending = 0; dev.error = "";
    buildViews(); selectView(viewFromHash() || "overview");
    refresh(true); startPolling();
  }
  function logout() {
    token = null;
    try { sessionStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ }
    showLogin();
  }

  // ---- polling ----------------------------------------------------------------------------------
  function startPolling() { stopPolling(); timer = setInterval(function () { if (!document.hidden) refresh(); }, POLL_MS); }
  function stopPolling() { if (timer) clearInterval(timer); timer = null; }
  document.addEventListener("visibilitychange", function () { if (!document.hidden && token) refresh(); });

  function refresh() {
    if (!token) return Promise.resolve();
    if (busy) { again = true; return Promise.resolve(); }
    busy = true;
    var since = samples.length ? samples[samples.length - 1].t : 0;
    return Promise.all([
      api("/v1/admin/overview" + (gameFilter ? "?gameId=" + encodeURIComponent(gameFilter) : "")),
      api("/v1/admin/metrics" + (since ? "?since=" + since : ""))
    ]).then(function (r) {
      data = r[0];
      samples = samples.concat(r[1].samples).slice(-360);
      setLive(true); $("#banner").hidden = true;
      render();
      if (data.hostedMode) {
        loadPending();
        if (view === "developers" && !dialogOpen()) loadDev(true);
      }
    }).catch(function (err) {
      if (err.status === 401 || err.status === 503) return logout();
      setLive(false);
      var b = $("#banner"); b.textContent = err.message || "Backend unreachable"; b.hidden = false;
    }).then(function () {
      busy = false;
      if (again) { again = false; refresh(); }
    });
  }
  function setLive(ok) { $("#live").className = "live" + (ok ? "" : " off"); $("#live").title = ok ? "Live" : "Offline"; }

  // ---- views ------------------------------------------------------------------------------------
  var el = {};
  function buildViews() {
    el = {};
    var ov = clear($("#view-overview"));
    el.kpis = h("div", { "class": "grid kpis" });
    el.charts = h("div", { "class": "grid cols" });
    ov.appendChild(el.kpis); ov.appendChild(el.charts);

    var sv = clear($("#view-servers"));
    var search = h("input", { type: "search", placeholder: "Search", "aria-label": "Search servers" });
    search.addEventListener("input", function () { query = search.value.toLowerCase(); renderServers(); });
    var names = ["all", "live", "stale"], labels = { all: "All", live: "Live", stale: "Stale" };
    el.chips = names.map(function (f) {
      var b = h("button", { "class": "chip", type: "button", "aria-pressed": String(f === filter), text: labels[f] });
      b.addEventListener("click", function () {
        filter = f;
        el.chips.forEach(function (c, i) { c.setAttribute("aria-pressed", String(names[i] === f)); });
        renderServers();
      });
      return b;
    });
    el.srvBody = h("div", { "class": "card scroll" });
    sv.appendChild(h("div", { "class": "toolbar" }, search, el.chips[0], el.chips[1], el.chips[2]));
    sv.appendChild(el.srvBody);

    el.clients = clear($("#view-clients"));
    el.system = clear($("#view-system"));
    buildDevelopers();
  }

  function selectView(name) {
    view = name;
    Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
      b.setAttribute("aria-selected", String(b.dataset.view === name));
    });
    Array.prototype.forEach.call(document.querySelectorAll(".view"), function (v) { v.hidden = v.dataset.view !== name; });
    if (location.hash !== "#" + name) history.replaceState(null, "", "#" + name);
    render();
    if (name === "developers" && data && data.hostedMode) loadDev(true);
  }
  function viewFromHash() {
    var v = location.hash.slice(1);
    return ["overview", "servers", "clients", "system", "developers"].indexOf(v) >= 0 ? v : null;
  }

  function col(key) { return samples.map(function (x) { return x[key]; }); }
  function last() { return samples[samples.length - 1]; }

  function render() {
    if (!data) return;
    // The Developers tab exists only in hosted mode; self-host looks exactly as before.
    $("#tabs [data-view=developers]").hidden = !data.hostedMode;
    if (view === "developers" && !data.hostedMode) return selectView("overview");
    var live = data.servers.filter(function (x) { return x.alive; }).length;
    $("#ver").textContent = "v" + data.version;
    $("#tab-servers").textContent = live ? String(live) : "";
    $("#tab-clients").textContent = data.relay.connections ? String(data.relay.connections) : "";
    $("#tab-developers").textContent = dev.pending ? String(dev.pending) : "";
    renderGameFilter();
    if (view === "overview") renderOverview(live);
    else if (view === "servers") renderServers();
    else if (view === "clients") renderClients();
    else if (view === "developers") { if (dev[DEV_KEYS[dev.sub]] === null && !dev.loading) loadDev(); }
    else renderSystem();
  }

  // Hosted mode: one game at a time in Overview / Servers / Clients (the API takes ?gameId=).
  function renderGameFilter() {
    var box = $("#game-filter");
    clear(box);
    var show = !!gameFilter && ["overview", "servers", "clients"].indexOf(view) >= 0;
    box.hidden = !show;
    if (!show) return;
    var x = h("button", { "class": "btn sm icon", type: "button", title: "Clear filter", "aria-label": "Clear filter" }, icon("x"));
    x.addEventListener("click", function () { setGameFilter(""); });
    box.appendChild(h("span", { "class": "chip tag", title: "Game" }, icon("game"), h("span", { "class": "mono", text: gameFilter }), x));
  }
  function setGameFilter(id, next) {
    gameFilter = id;
    if (next) selectView(next); else render();
    refresh();
  }

  function kpi(ic, label, value, unit, values, max) {
    return h("div", { "class": "card kpi" },
      h("div", { "class": "label" }, icon(ic), label),
      h("div", { "class": "value" }, value, unit ? h("small", { text: " " + unit }) : null),
      spark(values, max));
  }

  function renderOverview(live) {
    var l = last() || {};
    var players = data.servers.reduce(function (a, x) { return a + (x.alive ? x.players : 0); }, 0);
    var memPct = data.system.memTotal ? (l.hostMemUsed || 0) / data.system.memTotal * 100 : 0;
    var memPctSeries = samples.map(function (x) { return data.system.memTotal ? x.hostMemUsed / data.system.memTotal * 100 : 0; });
    clear(el.kpis);
    el.kpis.appendChild(kpi("server", "Servers", num(live), "", col("servers")));
    el.kpis.appendChild(kpi("users", "Players", num(players), "", col("players")));
    el.kpis.appendChild(kpi("plug", "Clients", num(data.relay.connections), "", col("relay")));
    el.kpis.appendChild(kpi("req", "Requests", (l.reqPerSec || 0).toFixed(1), "/s", col("reqPerSec")));
    el.kpis.appendChild(kpi("cpu", "CPU", pct(l.hostCpu || 0), "", col("hostCpu"), 100));
    el.kpis.appendChild(kpi("mem", "Memory", pct(memPct), "", memPctSeries, 100));

    clear(el.charts);
    var cpuSeries = [{ values: col("hostCpu"), cls: "s1" }, { values: col("procCpu").map(function (v) { return Math.min(100, v); }), cls: "s3" }];
    var cpuLegend = [{ cls: "s1", text: "Host " + pct(l.hostCpu || 0) }, { cls: "s3", text: "Backend " + pct(l.procCpu || 0) }];
    if (l.ctrCpu !== null && l.ctrCpu !== undefined) {
      cpuSeries.splice(1, 0, { values: col("ctrCpu").map(function (v) { return Math.min(100, v || 0); }), cls: "s2" });
      cpuLegend.splice(1, 0, { cls: "s2", text: "Container " + pct(l.ctrCpu) });
    }
    el.charts.appendChild(card("cpu", "CPU", chart(cpuSeries, 100), legend(cpuLegend)));

    var memSeries = [{ values: col("rss"), cls: "s1" }, { values: col("heapUsed"), cls: "s3" }];
    var memLegend = [{ cls: "s1", text: "RSS " + bytes(l.rss) }, { cls: "s3", text: "Heap " + bytes(l.heapUsed) }];
    if (l.ctrMem !== null && l.ctrMem !== undefined) {
      memSeries.splice(1, 0, { values: col("ctrMem").map(function (v) { return v || 0; }), cls: "s2" });
      memLegend.splice(1, 0, { cls: "s2", text: "Container " + bytes(l.ctrMem) });
    }
    el.charts.appendChild(card("mem", "Memory", chart(memSeries), legend(memLegend)));

    el.charts.appendChild(card("net", "Relay traffic",
      chart([{ values: col("relayKbpsDown"), cls: "s1" }, { values: col("relayKbpsUp"), cls: "s2" }]),
      legend([{ cls: "s1", text: "Down " + (l.relayKbpsDown || 0).toFixed(1) + " kbps" }, { cls: "s2", text: "Up " + (l.relayKbpsUp || 0).toFixed(1) + " kbps" }])));

    el.charts.appendChild(card("pulse", "Event loop",
      chart([{ values: col("lagMs"), cls: "s1" }]),
      legend([{ cls: "s1", text: (l.lagMs || 0).toFixed(1) + " ms p99" }])));
  }

  function matches(sv) {
    if (filter === "live" && !sv.alive) return false;
    if (filter === "stale" && sv.alive) return false;
    if (!query) return true;
    return [sv.name, sv.gameId, sv.map, sv.mode, sv.region, sv.version, sv.connectUrl, sv.id].join(" ").toLowerCase().indexOf(query) >= 0;
  }

  function renderServers() {
    if (!data) return;
    var rows = data.servers.filter(matches);
    clear(el.srvBody);
    if (!rows.length) { el.srvBody.appendChild(empty("server")); return; }
    var table = h("table", { "class": "table" });
    table.appendChild(h("thead", {}, h("tr", {},
      h("th", { title: "State" }), h("th", { text: "Name" }), h("th", { text: "Map" }),
      h("th", { "class": "num", text: "Players" }), h("th", { text: "Region" }), h("th", { text: "Ver" }),
      h("th", { text: "Connect" }), h("th", { "class": "num", text: "Beat" }),
      h("th", { "class": "num", title: "Relay clients" }, icon("plug")), h("th"))));
    var body = h("tbody");
    rows.forEach(function (sv) {
      var st = sv.alive ? sv.state : "stale";
      var open = !!expanded[sv.id];
      var chev = h("button", { "class": "btn sm icon", type: "button", "aria-label": "Details", "aria-expanded": String(open), title: "Details", style: open ? "transform:rotate(90deg)" : null }, icon("chevron"));
      chev.addEventListener("click", function () { expanded[sv.id] = !expanded[sv.id]; renderServers(); });
      var del = h("button", { "class": "btn sm danger icon", type: "button", "aria-label": "Remove", title: "Remove" }, icon("trash"));
      del.addEventListener("click", function () {
        confirmDialog("Remove " + sv.name + "?").then(function (ok) {
          if (!ok) return;
          api("/v1/admin/servers/" + sv.id, { method: "DELETE" }).then(function () { delete expanded[sv.id]; refresh(); }).catch(showError);
        });
      });
      var p = sv.maxPlayers ? sv.players / sv.maxPlayers * 100 : 0;
      body.appendChild(h("tr", { "class": "trow" },
        h("td", {}, h("span", { "class": "state " + st, title: st }, h("i"))),
        h("td", {}, h("div", { "class": "name", text: sv.name }), h("div", { "class": "sub", text: sv.gameId })),
        h("td", {}, h("div", { text: sv.map || "-" }), h("div", { "class": "sub", text: sv.mode || "" })),
        h("td", { "class": "num" }, sv.players + " / " + sv.maxPlayers, bar(p)),
        h("td", { text: sv.region }), h("td", { "class": "mono", text: sv.version }),
        h("td", { "class": "mono", text: sv.connectUrl }),
        h("td", { "class": "num", text: ago(sv.lastHeartbeat, data.now) }),
        h("td", { "class": "num", text: String(sv.relayClients) }),
        h("td", {}, h("div", { "class": "row end" }, chev, del))));
      if (open) {
        body.appendChild(h("tr", { "class": "detail" }, h("td", { colspan: 10 }, h("pre", {
          text: JSON.stringify({
            id: sv.id, game: sv.gameId, state: sv.state, registered: new Date(sv.createdAt).toISOString(),
            registeredFor: ago(sv.createdAt, data.now), lastHeartbeat: new Date(sv.lastHeartbeat).toISOString(), metadata: sv.metadata
          }, null, 2)
        }))));
      }
    });
    table.appendChild(body);
    el.srvBody.appendChild(table);
  }

  function renderClients() {
    var r = data.relay, p = data.players;
    clear(el.clients);
    var kp = h("div", { "class": "grid kpis" });
    kp.appendChild(kpi("plug", "Relay", num(r.connections), r.enabled ? "/ " + num(data.config.relayMaxTotal) : "off", col("relay")));
    kp.appendChild(kpi("users", "Online 5m", num(p.active5m), "", []));
    kp.appendChild(kpi("users", "Online 24h", num(p.active24h), "", []));
    kp.appendChild(kpi("users", "Players", num(p.total), "", []));
    el.clients.appendChild(kp);

    var rc = h("section", { "class": "card scroll" }, h("h3", {}, icon("plug")));
    if (!r.sessions.length) rc.appendChild(empty("plug"));
    else {
      var t = h("table", { "class": "table" });
      t.appendChild(h("thead", {}, h("tr", {}, h("th", { text: "IP" }), h("th", { text: "Origin" }), h("th", { text: "Server" }),
        h("th", { "class": "num", text: "Time" }), h("th", { "class": "num", text: "Up" }), h("th", { "class": "num", text: "Down" }), h("th"))));
      var b = h("tbody");
      r.sessions.forEach(function (x) {
        var kick = h("button", { "class": "btn sm danger icon", type: "button", "aria-label": "Disconnect", title: "Disconnect" }, icon("x"));
        kick.addEventListener("click", function () {
          confirmDialog("Disconnect " + x.ip + "?").then(function (ok) {
            if (ok) api("/v1/admin/relay/" + x.id, { method: "DELETE" }).then(function () { refresh(); }).catch(showError);
          });
        });
        b.appendChild(h("tr", { "class": "trow" },
          h("td", { "class": "mono", text: x.ip }), h("td", { "class": "mono", text: host(x.origin) || "-" }),
          h("td", {}, h("div", { "class": "name", text: x.serverName || "?" }), h("div", { "class": "sub", text: x.target })),
          h("td", { "class": "num", text: ago(x.since, data.now) }),
          h("td", { "class": "num", text: bytes(x.bytesUp) }), h("td", { "class": "num", text: bytes(x.bytesDown) }),
          h("td", {}, kick)));
      });
      t.appendChild(b); rc.appendChild(t);
    }
    el.clients.appendChild(rc);

    var pc = h("section", { "class": "card scroll", style: "margin-top:14px" }, h("h3", {}, icon("users")));
    if (!p.recent.length) pc.appendChild(empty("inbox"));
    else {
      var pt = h("table", { "class": "table" });
      pt.appendChild(h("thead", {}, h("tr", {}, h("th", { text: "Player" }), h("th", { "class": "num", text: "Seen" }), h("th", { "class": "num", text: "Joined" }))));
      var pb = h("tbody");
      p.recent.forEach(function (x) {
        var online = data.now - x.lastSeen < 5 * 60000;
        pb.appendChild(h("tr", { "class": "trow" },
          h("td", {}, h("span", { "class": "state " + (online ? "open" : "stale") }, h("i"), h("span", { "class": "name", text: x.name })), h("div", { "class": "sub", text: x.id })),
          h("td", { "class": "num", text: ago(x.lastSeen, data.now) }), h("td", { "class": "num", text: ago(x.createdAt, data.now) })));
      });
      pt.appendChild(pb); pc.appendChild(pt);
    }
    el.clients.appendChild(pc);

    function count(label, value) {
      return h("div", { "class": "card kpi" }, h("div", { "class": "label", text: label }), h("div", { "class": "value", text: num(value) }));
    }
    el.clients.appendChild(h("div", { "class": "grid kpis", style: "margin-top:14px" },
      count("Scores", data.counts.scores), count("Saves", data.counts.saves),
      count("Achievements", data.counts.achievements), count("Unlocks", data.counts.unlocks)));
  }

  function renderSystem() {
    var sys = data.system, l = last() || {}, c = sys.container;
    var memP = sys.memTotal ? (l.hostMemUsed || 0) / sys.memTotal * 100 : 0;
    var ctrMemP = c && c.memLimit && l.ctrMem !== null && l.ctrMem !== undefined ? l.ctrMem / c.memLimit * 100 : null;
    var ctrCpuP = c && l.ctrCpu !== null && l.ctrCpu !== undefined ? l.ctrCpu / ((c.cpuLimit || sys.cpuCount) || 1) : null;
    var diskP = sys.disk ? (1 - sys.disk.free / sys.disk.total) * 100 : null;
    clear(el.system);
    el.system.appendChild(h("div", { "class": "card gauges" },
      gauge("Host CPU", l.hostCpu, pct(l.hostCpu || 0)),
      gauge("Host RAM", memP, pct(memP)),
      gauge("Box CPU", ctrCpuP, pct(ctrCpuP || 0)),
      gauge("Box RAM", ctrMemP, pct(ctrMemP || 0)),
      gauge("Disk", diskP, pct(diskP || 0))));

    var g = h("div", { "class": "grid cols" });
    g.appendChild(card("cpu", "Host", facts([
      ["Name", sys.hostname], ["OS", sys.platform], ["Kernel", sys.release],
      ["CPU", sys.cpuCount + "x " + (sys.cpuModel || "?")], ["Load", (l.load1 || 0).toFixed(2)],
      ["RAM", bytes(l.hostMemUsed) + " / " + bytes(sys.memTotal)], ["Up", dur(sys.hostUptime)]])));
    g.appendChild(card("box", "Docker", c ? h("div", {}, facts([
      ["Cgroup", "v" + c.version],
      ["RAM", bytes(l.ctrMem) + " / " + (c.memLimit ? bytes(c.memLimit) : "no limit")],
      ["CPU", pct(l.ctrCpu || 0) + " of 1 core / " + (c.cpuLimit ? c.cpuLimit + " cores" : "no limit")]]),
      ctrMemP !== null ? bar(ctrMemP) : null) : empty("box", sys.docker ? "No cgroup data" : "Not in a container")));
    g.appendChild(card("req", "Backend", facts([
      ["Version", "v" + data.version], ["Node", sys.node], ["PID", sys.pid], ["Up", dur(data.uptime)],
      ["RSS", bytes(l.rss)], ["Heap", bytes(l.heapUsed)], ["Loop lag", (l.lagMs || 0).toFixed(1) + " ms"],
      ["Requests", (l.reqPerSec || 0).toFixed(1) + "/s"]])));
    g.appendChild(card("disk", "Storage", facts([
      ["Database", bytes(sys.dbBytes)],
      ["Disk free", sys.disk ? bytes(sys.disk.free) + " / " + bytes(sys.disk.total) : "-"]]), diskP !== null ? bar(diskP) : null));
    g.appendChild(card("plug", "Relay", facts([
      ["Enabled", data.relay.enabled ? "yes" : "no"], ["Open", data.relay.connections + " / " + data.config.relayMaxTotal],
      ["Per IP", data.config.relayMaxPerIp], ["Opened", num(data.relay.totals.opened)],
      ["Datagrams up", num(data.relay.totals.datagramsUp)], ["Datagrams down", num(data.relay.totals.datagramsDown)],
      ["Bytes up", bytes(data.relay.totals.bytesUp)], ["Bytes down", bytes(data.relay.totals.bytesDown)]])));
    g.appendChild(card("pulse", "Config", facts([
      ["Server TTL", data.config.serverTtl + " s"], ["itch.io login", data.config.itchLogin ? "on" : "off"],
      ["Client scores", data.config.clientScoreSubmit ? "on" : "off"], ["Public URL", data.config.publicUrl]])));
    el.system.appendChild(g);
  }

  // ---- hosted mode: Developers view -------------------------------------------------------------
  // Only reachable when the overview says hostedMode. Every API value goes in through textContent.
  var dv = {};
  function dialogOpen() { return $("#confirm").open || $("#form-dlg").open; }
  function when(ms) { return ms ? new Date(ms).toLocaleString() : "-"; }
  function badge(status) { return h("span", { "class": "badge " + status, text: status }); }
  function actionBtn(ic, title, cls, onclick) {
    return h("button", { "class": "btn sm icon " + cls, type: "button", title: title, "aria-label": title, onclick: onclick }, icon(ic));
  }
  function limit2(used, max) { return num(used) + " / " + num(max); }

  var toastTimer = null;
  function toast(text) {
    var t = $("#toast");
    if (!t) { t = h("p", { id: "toast", "class": "toast", role: "status" }); document.body.appendChild(t); }
    t.textContent = text; t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 3200);
  }

  /** Modal form. Resolves with {name: trimmed value} on OK, or null on cancel. opts.validate(values) returns an error text or "". */
  function formDialog(o) {
    var dlg = $("#form-dlg"), form = $("#form-dlg-form"), inputs = {};
    clear(form);
    form.appendChild(h("div", { "class": "dlg-title" + (o.danger ? " bad" : "") }, icon(o.icon || "check"), h("b", { text: o.title || "" })));
    form.appendChild(h("p", { text: o.text }));
    if (o.hint) form.appendChild(h("p", { "class": "muted small", text: o.hint }));
    (o.fields || []).forEach(function (f) {
      var isNum = f.type === "number";
      var input = h("input", {
        type: f.type || "text", name: f.name, placeholder: f.placeholder || "", maxlength: f.maxlength, min: f.min,
        step: isNum ? "1" : null, inputmode: isNum ? "numeric" : null, autocomplete: "off", spellcheck: "false",
        "aria-label": f.label, value: f.value
      });
      inputs[f.name] = input;
      form.appendChild(h("label", { "class": "field" }, h("span", { text: f.label }), input));
    });
    var msg = h("p", { "class": "login-msg", role: "alert" });
    form.appendChild(msg);
    var cancel = h("button", { "class": "btn", type: "button", title: "Cancel", "aria-label": "Cancel" }, icon("x"));
    cancel.addEventListener("click", function () { dlg.close("cancel"); });
    var ok = h("button", { "class": "btn " + (o.danger ? "danger fill" : "primary"), type: "submit", value: "ok", title: "Confirm", "aria-label": "Confirm" }, icon("check"));
    form.appendChild(h("div", { "class": "row end" }, cancel, ok));
    function read() { var v = {}; Object.keys(inputs).forEach(function (k) { v[k] = inputs[k].value.trim(); }); return v; }
    form.onsubmit = function (e) {
      var m = o.validate ? o.validate(read()) : "";
      if (m) { e.preventDefault(); msg.textContent = m; }
    };
    return new Promise(function (resolve) {
      dlg.addEventListener("close", function onClose() {
        dlg.removeEventListener("close", onClose);
        resolve(dlg.returnValue === "ok" ? read() : null);
      });
      dlg.returnValue = "cancel";
      dlg.showModal();
      (inputs[Object.keys(inputs)[0]] || ok).focus();
    });
  }

  function loadPending() {
    return api("/v1/admin/developers?status=pending").then(function (r) {
      dev.pending = r.developers.length;
      $("#tab-developers").textContent = dev.pending ? String(dev.pending) : "";
    }).catch(function (err) { if (err.status === 401 || err.status === 503) logout(); });
  }

  function loadDev(silent) {
    if (!token) return Promise.resolve();
    var sub = dev.sub, path;
    if (sub === "developers") path = "/v1/admin/developers" + (dev.status ? "?status=" + dev.status : "");
    else if (sub === "games") path = "/v1/admin/games";
    else path = "/v1/admin/audit?limit=" + dev.limit;
    var seq = ++dev.seq;
    dev.loading = true;
    if (!silent) renderDevelopers();
    return api(path).then(function (r) {
      if (seq !== dev.seq) return;
      dev.loading = false; dev.error = "";
      if (sub === "developers") dev.devs = r.developers;
      else if (sub === "games") { dev.games = r.games; dev.defaults = r.defaults || null; }
      else dev.audit = r.entries;
      renderDevelopers();
    }).catch(function (err) {
      if (err.status === 401 || err.status === 503) return logout();
      if (seq !== dev.seq) return;
      dev.loading = false; dev.error = err.message || "Failed";
      renderDevelopers();
    });
  }

  function buildDevelopers() {
    var root = clear($("#view-developers"));
    var subs = [["developers", "code", "Developers"], ["games", "game", "Games"], ["audit", "shield", "Audit"]];
    dv.subs = subs.map(function (x) { return x[0]; });
    dv.seg = subs.map(function (x) {
      var b = h("button", { type: "button", title: x[2], "aria-pressed": "false" }, icon(x[1]), h("span", { text: x[2] }));
      b.addEventListener("click", function () {
        dev.sub = x[0]; dev.error = "";
        renderDevelopers();
        loadDev(dev[DEV_KEYS[x[0]]] !== null);
      });
      return b;
    });

    function chips(list, current, onPick) {
      return list.map(function (it) {
        var b = h("button", { "class": "chip", type: "button", "aria-pressed": "false", text: it[1] });
        b.addEventListener("click", function () { onPick(it[0]); });
        b.dataset.value = String(it[0]);
        return b;
      });
    }
    function refreshBtn() {
      return h("button", { "class": "btn icon", type: "button", title: "Refresh", "aria-label": "Refresh", onclick: function () { loadPending(); loadDev(dev[DEV_KEYS[dev.sub]] !== null); } }, icon("refresh"));
    }
    dv.statusChips = chips([["", "All"], ["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["suspended", "Suspended"]], dev.status, function (v) {
      dev.status = v; dev.devs = null; loadDev();
    });
    var search = h("input", { type: "search", placeholder: "Game id, name, developer", "aria-label": "Filter games", value: dev.gameQuery, autocomplete: "off" });
    search.addEventListener("input", function () { dev.gameQuery = search.value.toLowerCase(); renderDevelopers(); });
    dv.limitChips = chips([[50, "50"], [100, "100"], [200, "200"]], dev.limit, function (v) {
      dev.limit = Number(v); dev.audit = null; loadDev();
    });
    dv.bars = {
      developers: h("div", { "class": "toolbar tight" }, dv.statusChips, refreshBtn()),
      games: h("div", { "class": "toolbar tight" }, search, refreshBtn()),
      audit: h("div", { "class": "toolbar tight" }, dv.limitChips, refreshBtn())
    };
    dv.body = h("div", { "class": "card scroll" });
    root.appendChild(h("div", { "class": "toolbar" }, h("div", { "class": "seg", role: "group", "aria-label": "Section" }, dv.seg), dv.bars.developers, dv.bars.games, dv.bars.audit));
    root.appendChild(dv.body);
  }

  function renderDevelopers() {
    if (!dv.body) return;
    dv.subs.forEach(function (name, i) {
      dv.seg[i].setAttribute("aria-pressed", String(name === dev.sub));
      dv.bars[name].hidden = name !== dev.sub;
    });
    dv.statusChips.forEach(function (c) { c.setAttribute("aria-pressed", String(c.dataset.value === dev.status)); });
    dv.limitChips.forEach(function (c) { c.setAttribute("aria-pressed", String(c.dataset.value === String(dev.limit))); });
    clear(dv.body);
    var rows = dev[DEV_KEYS[dev.sub]];
    if (dev.error) dv.body.appendChild(h("p", { "class": "banner", text: dev.error }));
    if (rows === null) {
      if (!dev.error) dv.body.appendChild(h("div", { "class": "empty loading" }, icon("pulse")));
      return;
    }
    if (dev.sub === "developers") renderDevTable(rows);
    else if (dev.sub === "games") renderGameTable(rows);
    else renderAuditTable(rows);
  }

  function decide(d, action) {
    var spec = {
      approve: { title: "Approve", icon: "check", danger: false, hint: "" },
      reject: { title: "Reject", icon: "x", danger: true, hint: "Their games are suspended." },
      suspend: { title: "Suspend", icon: "pause", danger: true, hint: "Their games are suspended and they cannot sign in." }
    }[action];
    formDialog({
      title: spec.title, icon: spec.icon, danger: spec.danger, text: d.email, hint: spec.hint,
      fields: [{ name: "note", label: "Note", type: "text", maxlength: 500, placeholder: "Note (optional)" }]
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/developers/" + d.id + "/" + action, { method: "POST", body: vals.note ? { note: vals.note } : {} }).then(function (r) {
        toast(spec.title + ": " + d.email + (r.gamesSuspended ? " (" + r.gamesSuspended + " games suspended)" : ""));
        loadDev(true); loadPending();
      });
    }).catch(showError);
  }

  function renderDevTable(rows) {
    if (!rows.length) { dv.body.appendChild(empty("code")); return; }
    var table = h("table", { "class": "table" });
    table.appendChild(h("thead", {}, h("tr", {},
      h("th", { text: "Email" }), h("th", { text: "Status" }), h("th", { "class": "num", title: "Games" }, icon("game")),
      h("th", { text: "Created" }), h("th", { text: "Decided" }), h("th"))));
    var body = h("tbody");
    rows.forEach(function (d) {
      var acts = [];
      if (d.status !== "approved") acts.push(actionBtn("check", "Approve", "ok", function () { decide(d, "approve"); }));
      if (d.status === "pending") acts.push(actionBtn("x", "Reject", "danger", function () { decide(d, "reject"); }));
      if (d.status === "approved") acts.push(actionBtn("pause", "Suspend", "danger", function () { decide(d, "suspend"); }));
      body.appendChild(h("tr", { "class": "trow" },
        h("td", {}, h("div", { "class": "name", text: d.email }), d.note ? h("div", { "class": "sub", title: d.note, text: d.note }) : null),
        h("td", {}, badge(d.status)),
        h("td", { "class": "num", text: num(d.games) }),
        h("td", { text: when(d.createdAt) }), h("td", { text: when(d.decidedAt) }),
        h("td", {}, h("div", { "class": "row end" }, acts))));
    });
    table.appendChild(body);
    dv.body.appendChild(table);
  }

  function gameAction(g, action) {
    var on = action === "activate";
    formDialog({
      title: on ? "Activate" : "Suspend", icon: on ? "play" : "pause", danger: !on, text: g.name + "  " + g.id,
      hint: on ? "" : "Its servers and players are refused until it is activated."
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/games/" + encodeURIComponent(g.id) + "/" + action, { method: "POST" }).then(function () {
        toast((on ? "Activated: " : "Suspended: ") + g.name);
        loadDev(true);
      });
    }).catch(showError);
  }

  var QUOTA_FIELDS = [["maxServers", "Servers"], ["maxPlayers", "Players"], ["maxSaveBytesTotal", "Save bytes"], ["requestsPerMinute", "Requests / min"]];
  function editQuotas(g) {
    var def = dev.defaults || {};
    formDialog({
      title: "Quotas", icon: "edit", text: g.name + "  " + g.id, hint: "Empty = default.",
      fields: QUOTA_FIELDS.map(function (k) {
        var cur = g.quotas[k[0]];
        return {
          name: k[0], label: k[1], type: "number", min: 0,
          placeholder: def[k[0]] !== undefined ? "Default " + num(def[k[0]]) : "Default",
          value: cur !== def[k[0]] ? String(cur) : ""
        };
      }),
      validate: function (v) {
        for (var i = 0; i < QUOTA_FIELDS.length; i++) {
          var t = v[QUOTA_FIELDS[i][0]];
          if (t !== "" && (!/^\d{1,15}$/.test(t))) return QUOTA_FIELDS[i][1] + ": whole number, 0 or more";
        }
        return "";
      }
    }).then(function (vals) {
      if (!vals) return;
      var body = {};
      QUOTA_FIELDS.forEach(function (k) { body[k[0]] = vals[k[0]] === "" ? null : Number(vals[k[0]]); });
      return api("/v1/admin/games/" + encodeURIComponent(g.id) + "/quotas", { method: "PATCH", body: body }).then(function () {
        toast("Quotas saved: " + g.name);
        loadDev(true);
      });
    }).catch(showError);
  }

  function renderGameTable(all) {
    var q = dev.gameQuery;
    var rows = !q ? all : all.filter(function (g) {
      return [g.id, g.name, g.developer ? g.developer.email : ""].join(" ").toLowerCase().indexOf(q) >= 0;
    });
    if (!rows.length) { dv.body.appendChild(empty("game")); return; }
    var table = h("table", { "class": "table compact" });
    table.appendChild(h("thead", {}, h("tr", {},
      h("th", { text: "Game" }), h("th", { text: "Name" }), h("th", { text: "Developer" }), h("th", { text: "Status" }),
      h("th", { "class": "num", title: "Servers used / limit" }, icon("server")),
      h("th", { "class": "num", title: "Players used / limit" }, icon("users")),
      h("th", { "class": "num", title: "Save data used / limit" }, icon("disk")),
      h("th", { "class": "num", title: "Requests this minute / limit" }, icon("req")), h("th"))));
    var body = h("tbody");
    rows.forEach(function (g) {
      var u = g.usage || {}, qt = g.quotas || {};
      var acts = [
        actionBtn("server", "Servers", "", function () { setGameFilter(g.id, "servers"); }),
        actionBtn("users", "Clients", "", function () { setGameFilter(g.id, "clients"); }),
        actionBtn("edit", "Edit quotas", "", function () { editQuotas(g); }),
        g.status === "active"
          ? actionBtn("pause", "Suspend", "danger", function () { gameAction(g, "suspend"); })
          : actionBtn("play", "Activate", "ok", function () { gameAction(g, "activate"); })
      ];
      body.appendChild(h("tr", { "class": "trow" },
        h("td", {}, h("div", { "class": "row center" }, h("span", { "class": "mono", text: g.id }),
          actionBtn("copy", "Copy id", "", function () { copy(g.id); toast("Copied " + g.id); }))),
        h("td", {}, h("div", { "class": "name", text: g.name })),
        h("td", {}, g.developer ? h("div", { text: g.developer.email || "-" }) : h("span", { "class": "muted", text: "-" }),
          g.developer && g.developer.status && g.developer.status !== "approved" ? h("div", { "class": "sub", text: g.developer.status }) : null),
        h("td", {}, badge(g.status)),
        h("td", { "class": "num", text: limit2(u.servers, qt.maxServers) }),
        h("td", { "class": "num", text: limit2(u.players, qt.maxPlayers) }),
        h("td", { "class": "num", text: bytes(u.saveBytes) + " / " + bytes(qt.maxSaveBytesTotal) }),
        h("td", { "class": "num", text: limit2(u.requestsThisMinute, qt.requestsPerMinute) }),
        h("td", {}, h("div", { "class": "row end" }, acts))));
    });
    table.appendChild(body);
    dv.body.appendChild(table);
  }

  function detailText(d) {
    if (d === null || d === undefined || d === "") return "";
    if (typeof d !== "object") return String(d);
    return Object.keys(d).filter(function (k) { return d[k] !== "" && d[k] !== null && d[k] !== undefined; }).map(function (k) {
      var v = d[k];
      return k + ": " + (typeof v === "object" ? JSON.stringify(v) : String(v));
    }).join(", ");
  }
  function renderAuditTable(rows) {
    if (!rows.length) { dv.body.appendChild(empty("inbox")); return; }
    var table = h("table", { "class": "table" });
    table.appendChild(h("thead", {}, h("tr", {}, h("th", { text: "Time" }), h("th", { text: "Actor" }), h("th", { text: "Action" }), h("th", { text: "Target" }), h("th", { text: "Detail" }))));
    var body = h("tbody");
    rows.forEach(function (e) {
      var full = detailText(e.detail);
      body.appendChild(h("tr", { "class": "trow" },
        h("td", { "class": "nowrap", text: when(e.at) }),
        h("td", { text: e.actor }),
        h("td", { "class": "mono", text: e.action }),
        h("td", { "class": "mono", text: e.target || "-" }),
        h("td", { "class": "sub clip", title: full, text: full.length > 120 ? full.slice(0, 117) + "..." : full })));
    });
    table.appendChild(body);
    dv.body.appendChild(table);
  }

  // ---- misc UI ----------------------------------------------------------------------------------
  function confirmDialog(text) {
    var dlg = $("#confirm");
    $("#confirm-text").textContent = text;
    return new Promise(function (resolve) {
      dlg.addEventListener("close", function onClose() {
        dlg.removeEventListener("close", onClose);
        resolve(dlg.returnValue === "ok");
      });
      dlg.returnValue = "cancel";
      dlg.showModal();
    });
  }
  function showError(err) {
    if (err && (err.status === 401 || err.status === 503)) return logout();
    var b = $("#banner"); b.textContent = (err && err.message) || "Failed"; b.hidden = false;
  }

  // ---- boot -------------------------------------------------------------------------------------
  setupTheme();
  Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
    b.addEventListener("click", function () { selectView(b.dataset.view); });
  });
  window.addEventListener("hashchange", function () { var v = viewFromHash(); if (v && token && v !== view) selectView(v); });
  $("#logout-btn").addEventListener("click", logout);

  function showDisabledHint(err) {
    var m = $(".login-msg");
    if (err && err.status === 503 && m) m.textContent = err.message;
  }
  var saved = null;
  try { saved = sessionStorage.getItem(TOKEN_KEY); } catch (e) { /* ignore */ }
  if (saved) {
    token = saved;
    api("/v1/admin/ping").then(function () { startSession(saved); }).catch(function (err) {
      token = null;
      showLogin();
      showDisabledHint(err);
    });
  } else {
    showLogin();
    // Tells us whether the dashboard is enabled at all (503 = no ADMIN_KEY on the backend).
    api("/v1/admin/ping", { token: "" }).catch(showDisabledHint);
  }
})();
