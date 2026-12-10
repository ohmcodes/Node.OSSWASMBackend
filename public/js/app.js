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
    shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
    key: "M14.5 9.5a4 4 0 1 0-3.9 3.1L4 19.2V21h2.5v-2H9v-2.5h2l1.4-1.4A4 4 0 0 0 14.5 9.5zM16 7.5h.01",
    open: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
    back: "M19 12H5M11 6l-6 6 6 6"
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
  var devFilter = "";        // hosted mode: ... or to all games of one developer
  var devList = [];          // hosted mode: developers with counts (feeds the selects)
  var dev = {                // hosted mode: Developers view
    sub: "developers", status: "pending", search: "", gameQuery: "", gameDevId: "", defaults: null, pending: 0,
    auditFilter: { developerId: "", developer: "", gameId: "", action: "", q: "", range: "all" }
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
    gameFilter = ""; devFilter = ""; devList = []; dev.pending = 0;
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
      api("/v1/admin/overview" + scopeQuery()),
      api("/v1/admin/metrics" + (since ? "?since=" + since : ""))
    ]).then(function (r) {
      data = r[0];
      samples = samples.concat(r[1].samples).slice(-360);
      setLive(true); $("#banner").hidden = true;
      render();
      if (view === "servers") el.rooms.load();
      if (data.hostedMode) {
        loadDevList();
        if (view === "developers" && !dialogOpen()) reloadDev();
        else if (view === "game" && !dialogOpen()) enterGame();
        else if (view === "clients") reloadPlayers(false);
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

  /** api() in the shape js/rooms.js expects. */
  function roomCall(method, path, body) {
    return api(path, { method: method, body: body }).then(
      function (data) { return { status: method === "POST" ? 201 : 200, data: data }; },
      function (err) { if (err.status === 401) logout(); return { status: err.status || 0, data: { message: err.message } }; });
  }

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
    el.srvBody = h("div", { "class": "card" });
    el.srvTable = null; el.relayTable = null; el.playerTable = null; el.clientsBuilt = false;
    sv.appendChild(h("div", { "class": "toolbar" }, search, el.chips[0], el.chips[1], el.chips[2]));
    sv.appendChild(el.srvBody);
    el.rooms = OSSRooms.panel({ base: "/v1/admin", askGame: true, call: roomCall });
    sv.appendChild(h("div", { "class": "card rooms-card" }, h("h3", null, icon("server"), "Managed servers"), el.rooms.el));

    el.clients = clear($("#view-clients"));
    el.system = clear($("#view-system"));
    el.devSelect = null; el.filterSig = "";
    buildDevelopers();
    clear($("#view-game")); gv.built = "";
  }

  function selectView(name) {
    view = name;
    Array.prototype.forEach.call(document.querySelectorAll("#tabs button"), function (b) {
      b.setAttribute("aria-selected", String(b.dataset.view === (name === "game" ? "developers" : name)));
    });
    Array.prototype.forEach.call(document.querySelectorAll(".view"), function (v) { v.hidden = v.dataset.view !== name; });
    var hash = name === "game" ? "game/" + gv.id : name;
    if (location.hash !== "#" + hash) history.replaceState(null, "", "#" + hash);
    render();
    if (data && name === "servers") el.rooms.load();
    if (data && data.hostedMode) {
      if (name === "developers") { dv.loaded[dev.sub] = true; reloadDev(); }
      else if (name === "game") enterGame();
      else if (name === "servers" || name === "clients") loadDevList();
    }
  }
  function viewFromHash() {
    var v = location.hash.slice(1);
    var m = /^game\/([A-Za-z0-9_.-]{1,64})$/.exec(v);
    if (m) { gv.id = m[1]; return "game"; }
    return ["overview", "servers", "clients", "system", "developers"].indexOf(v) >= 0 ? v : null;
  }

  function col(key) { return samples.map(function (x) { return x[key]; }); }
  function last() { return samples[samples.length - 1]; }

  function render() {
    if (!data) return;
    // The Developers tab exists only in hosted mode; self-host looks exactly as before.
    $("#tabs [data-view=developers]").hidden = !data.hostedMode;
    if ((view === "developers" || view === "game") && !data.hostedMode) return selectView("overview");
    var live = data.servers.filter(function (x) { return x.alive; }).length;
    $("#ver").textContent = "v" + data.version;
    $("#tab-servers").textContent = live ? String(live) : "";
    $("#tab-clients").textContent = data.relay.shown ? String(data.relay.shown) : "";
    $("#tab-developers").textContent = dev.pending ? String(dev.pending) : "";
    renderGameFilter();
    if (view === "overview") renderOverview(live);
    else if (view === "servers") renderServers();
    else if (view === "clients") renderClients();
    else if (view === "developers" || view === "game") { /* own tables: loaded by selectView and the 5 s poll */ }
    else renderSystem();
  }

  // Hosted mode: Overview / Servers / Clients can be narrowed to one developer (select) or one game (chip).
  function scopeQuery() {
    if (gameFilter) return "?gameId=" + encodeURIComponent(gameFilter);
    if (devFilter) return "?developerId=" + encodeURIComponent(devFilter);
    return "";
  }
  function scopeObj() { return gameFilter ? { gameId: gameFilter } : { developerId: devFilter }; }
  function renderGameFilter() {
    var box = $("#game-filter");
    var show = !!(data && data.hostedMode) && ["overview", "servers", "clients"].indexOf(view) >= 0;
    box.hidden = !show;
    if (!show) return;
    if (!el.devSelect) {
      el.devSelect = h("select", { "aria-label": "Developer", title: "Developer" });
      el.devSelect.addEventListener("change", function () {
        devFilter = el.devSelect.value; gameFilter = "";
        el.filterSig = ""; render(); refresh(); reloadPlayers(true);
      });
    }
    syncDevSelect(el.devSelect, "All developers");
    el.devSelect.value = devFilter;
    var sig = [gameFilter, view].join("|");
    if (el.filterSig === sig && box.firstChild) return;
    el.filterSig = sig;
    clear(box);
    box.appendChild(h("label", { "class": "field-inline" }, icon("code"), el.devSelect));
    if (gameFilter) {
      var x = h("button", { "class": "btn sm icon", type: "button", title: "Clear filter", "aria-label": "Clear filter" }, icon("x"));
      x.addEventListener("click", function () { setGameFilter(""); });
      box.appendChild(h("span", { "class": "chip tag", title: "Game" }, icon("game"), h("span", { "class": "mono", text: gameFilter }), x));
    }
  }
  function setGameFilter(id, next) {
    gameFilter = id;
    if (id) devFilter = "";
    el.filterSig = "";
    if (next) selectView(next); else render();
    refresh();
    reloadPlayers(true);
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

  function srvColumns(hosted) {
    var cols = [
      { key: "state", label: "", title: "State", sort: function (r) { return r.alive ? (r.state === "open" ? 0 : 1) : 2; }, render: function (sv) {
          var st = sv.alive ? sv.state : "stale";
          return h("span", { "class": "state " + st, title: st }, h("i"));
        } },
      { key: "name", label: "Name", sort: true, render: function (sv) {
          return [h("div", { "class": "name", text: sv.name }), hosted ? null : h("div", { "class": "sub", text: sv.gameId })];
        } }
    ];
    if (hosted) {
      cols.push({ key: "developerEmail", label: "Developer", sort: true, render: function (sv) { return sv.developerEmail || "-"; } });
      cols.push({ key: "gameName", label: "Game", sort: true, render: function (sv) {
        return [h("div", { text: sv.gameName || "-" }), h("div", { "class": "sub", text: sv.gameId })];
      } });
    }
    cols.push(
      { key: "map", label: "Map", sort: true, render: function (sv) { return [h("div", { text: sv.map || "-" }), h("div", { "class": "sub", text: sv.mode || "" })]; } },
      { key: "players", label: "Players", className: "num", sort: true, firstDir: "desc", render: function (sv) {
          return [sv.players + " / " + sv.maxPlayers, bar(sv.maxPlayers ? sv.players / sv.maxPlayers * 100 : 0)];
        } },
      { key: "region", label: "Region", sort: true },
      { key: "version", label: "Ver", sort: true, className: "mono" },
      { key: "connectUrl", label: "Connect", sort: true, className: "mono" },
      { key: "lastHeartbeat", label: "Beat", className: "num", sort: true, render: function (sv) { return ago(sv.lastHeartbeat, data.now); } },
      { key: "relayClients", label: icon("plug"), title: "Relay clients", className: "num", sort: true, firstDir: "desc", render: function (sv) { return String(sv.relayClients); } },
      { key: "actions", label: "", render: function (sv) {
          var open = !!expanded[sv.id];
          var chev = h("button", { "class": "btn sm icon", type: "button", "aria-label": "Details", "aria-expanded": String(open), title: "Details", style: open ? "transform:rotate(90deg)" : null }, icon("chevron"));
          chev.addEventListener("click", function () { expanded[sv.id] = !expanded[sv.id]; el.srvTable.redraw(); });
          var del = h("button", { "class": "btn sm danger icon", type: "button", "aria-label": "Remove", title: "Remove" }, icon("trash"));
          del.addEventListener("click", function () {
            confirmDialog("Remove " + sv.name + "?").then(function (ok) {
              if (!ok) return;
              api("/v1/admin/servers/" + sv.id, { method: "DELETE" }).then(function () { delete expanded[sv.id]; refresh(); }).catch(showError);
            });
          });
          return h("div", { "class": "row end" }, chev, del);
        } }
    );
    return cols;
  }

  function renderServers() {
    if (!data) return;
    if (!el.srvTable) {
      var hosted = !!data.hostedMode;
      el.srvTable = OSSTable.create({
        id: hosted ? "servers-hosted" : "servers", columns: srvColumns(hosted), defaultSort: { key: "lastHeartbeat", dir: "desc" },
        empty: function () { return empty("server"); },
        detail: function (sv) {
          if (!expanded[sv.id]) return null;
          return h("pre", {
            text: JSON.stringify({
              id: sv.id, game: sv.gameId, state: sv.state, registered: new Date(sv.createdAt).toISOString(),
              registeredFor: ago(sv.createdAt, data.now), lastHeartbeat: new Date(sv.lastHeartbeat).toISOString(), metadata: sv.metadata
            }, null, 2)
          });
        }
      });
      clear(el.srvBody); el.srvBody.appendChild(el.srvTable.el);
    }
    el.srvTable.setRows(data.servers.filter(matches));
  }

  function relayColumns(hosted) {
    var cols = [
      { key: "ip", label: "IP", sort: true, className: "mono" },
      { key: "origin", label: "Origin", sort: function (x) { return host(x.origin); }, className: "mono", render: function (x) { return host(x.origin) || "-"; } }
    ];
    if (hosted) {
      cols.push({ key: "developerEmail", label: "Developer", sort: true, render: function (x) { return x.developerEmail || "-"; } });
      cols.push({ key: "gameName", label: "Game", sort: true, render: function (x) { return [h("div", { text: x.gameName || "-" }), h("div", { "class": "sub", text: x.gameId || "" })]; } });
    }
    cols.push(
      { key: "serverName", label: "Server", sort: true, render: function (x) { return [h("div", { "class": "name", text: x.serverName || "?" }), h("div", { "class": "sub", text: x.target })]; } },
      { key: "since", label: "Time", className: "num", sort: true, render: function (x) { return ago(x.since, data.now); } },
      { key: "bytesUp", label: "Up", className: "num", sort: true, firstDir: "desc", render: function (x) { return bytes(x.bytesUp); } },
      { key: "bytesDown", label: "Down", className: "num", sort: true, firstDir: "desc", render: function (x) { return bytes(x.bytesDown); } },
      { key: "actions", label: "", render: function (x) {
          var kick = h("button", { "class": "btn sm danger icon", type: "button", "aria-label": "Disconnect", title: "Disconnect" }, icon("x"));
          kick.addEventListener("click", function () {
            confirmDialog("Disconnect " + x.ip + "?").then(function (ok) {
              if (ok) api("/v1/admin/relay/" + x.id, { method: "DELETE" }).then(function () { refresh(); }).catch(showError);
            });
          });
          return kick;
        } }
    );
    return cols;
  }

  function playerColumns(hosted) {
    var cols = [
      { key: "name", label: "Player", sort: true, render: function (x) {
          var online = data.now - x.lastSeen < 5 * 60000;
          return [h("span", { "class": "state " + (online ? "open" : "stale") }, h("i"), h("span", { "class": "name", text: x.name })), h("div", { "class": "sub", text: x.id })];
        } }
    ];
    if (hosted) {
      cols.push({ key: "developer", label: "Developer", sort: true, render: function (x) { return x.developerEmail || "-"; } });
      cols.push({ key: "game", label: "Game", sort: true, render: function (x) { return [h("div", { text: x.gameName || "-" }), h("div", { "class": "sub", text: x.gameId })]; } });
    }
    cols.push(
      { key: "lastSeen", label: "Seen", className: "num", sort: true, firstDir: "desc", render: function (x) { return ago(x.lastSeen, data.now); } },
      { key: "createdAt", label: "Joined", className: "num", sort: true, firstDir: "desc", render: function (x) { return ago(x.createdAt, data.now); } }
    );
    return cols;
  }

  /** Hosted: players come from the paged API (server-side). Self-host: the 25 most recent from the overview. */
  function reloadPlayers(reset) {
    if (!el.playerTable || !data || !data.hostedMode) return Promise.resolve();
    return reset ? el.playerTable.reset() : el.playerTable.reload();
  }

  function ensureClients() {
    if (el.clientsBuilt) return;
    el.clientsBuilt = true;
    var hosted = !!data.hostedMode;
    el.cKpis = h("div", { "class": "grid kpis" });
    el.relayTable = OSSTable.create({ id: hosted ? "relay-hosted" : "relay", columns: relayColumns(hosted), defaultSort: { key: "since", dir: "asc" }, empty: function () { return empty("plug"); } });
    el.playerTable = OSSTable.create(Object.assign({
      id: hosted ? "players-hosted" : "players", columns: playerColumns(hosted), defaultSort: { key: "lastSeen", dir: "desc" }, empty: function () { return empty("inbox"); }
    }, hosted ? {
      load: function (q) {
        return api("/v1/admin/players" + qs(Object.assign(scopeObj(), pageParams(q)))).then(function (r) { return { rows: r.items, total: r.total }; });
      },
      onError: showError
    } : {}));
    el.cCounts = h("div", { "class": "grid kpis gap-top" });
    clear(el.clients);
    el.clients.appendChild(el.cKpis);
    el.clients.appendChild(h("section", { "class": "card" }, h("h3", {}, icon("plug"), "Relay clients"), el.relayTable.el));
    el.clients.appendChild(h("section", { "class": "card gap-top" }, h("h3", {}, icon("users"), "Players"), el.playerTable.el));
    el.clients.appendChild(el.cCounts);
    if (hosted) el.playerTable.reload();
  }

  function renderClients() {
    ensureClients();
    var r = data.relay, p = data.players;
    clear(el.cKpis);
    el.cKpis.appendChild(kpi("plug", "Relay", num(r.shown !== undefined ? r.shown : r.connections), r.enabled ? "/ " + num(data.config.relayMaxTotal) : "off", col("relay")));
    el.cKpis.appendChild(kpi("users", "Online 5m", num(p.active5m), "", []));
    el.cKpis.appendChild(kpi("users", "Online 24h", num(p.active24h), "", []));
    el.cKpis.appendChild(kpi("users", "Players", num(p.total), "", []));
    el.relayTable.setRows(r.sessions);
    if (!data.hostedMode) el.playerTable.setRows(p.recent);

    function count(label, value) {
      return h("div", { "class": "card kpi" }, h("div", { "class": "label", text: label }), h("div", { "class": "value", text: num(value) }));
    }
    clear(el.cCounts);
    [count("Scores", data.counts.scores), count("Saves", data.counts.saves),
      count("Achievements", data.counts.achievements), count("Unlocks", data.counts.unlocks)].forEach(function (c) { el.cCounts.appendChild(c); });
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

  // ---- list helpers ------------------------------------------------------------------------------
  function qs(obj) {
    var parts = [];
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      if (v === "" || v === null || v === undefined) return;
      parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(v));
    });
    return parts.length ? "?" + parts.join("&") : "";
  }
  function pageParams(q) { return { limit: q.limit, offset: q.offset, sort: q.sort, dir: q.dir }; }
  function debounce(fn, ms) {
    var t = null;
    return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  // ---- developers list (feeds the developer selects and the pending badge) ---------------------------
  var devSig = "";
  function devLabel(d) {
    return d.email + " (" + d.games + " games, " + d.servers + " servers, " + d.players + " players, " + d.clients + " clients)";
  }
  function loadDevList() {
    if (!token) return Promise.resolve();
    return api("/v1/admin/developers?limit=500&sort=email&dir=asc").then(function (r) {
      devList = r.developers;
      dev.pending = devList.filter(function (d) { return d.status === "pending"; }).length;
      devSig = devList.map(function (d) { return [d.id, d.games, d.servers, d.players, d.clients].join(":"); }).join(",");
      $("#tab-developers").textContent = dev.pending ? String(dev.pending) : "";
      renderGameFilter();
      if (dv.gameDev) syncDevSelect(dv.gameDev, "All developers");
      if (dv.auditDev) syncDevSelect(dv.auditDev, "All developers");
    }).catch(function (err) { if (err.status === 401 || err.status === 503) logout(); });
  }
  /** Rebuilds the options only when the list changed, so an open drop-down is not closed by the 5 s refresh. */
  function syncDevSelect(select, allLabel) {
    if (select._sig === devSig && select.options.length) return;
    var cur = select.value;
    clear(select);
    select.appendChild(h("option", { value: "", text: allLabel }));
    devList.forEach(function (d) { select.appendChild(h("option", { value: d.id, text: devLabel(d) })); });
    select._sig = devSig;
    select.value = cur;
  }

  function reloadDev() {
    var t = dv.tables && dv.tables[dev.sub];
    return t ? t.reload() : Promise.resolve();
  }
  function afterDevChange() { loadDevList(); reloadDev(); }

  function buildDevelopers() {
    var root = clear($("#view-developers"));
    dv.subs = ["developers", "games", "audit"];
    var labels = [["developers", "code", "Developers"], ["games", "game", "Games"], ["audit", "shield", "Audit"]];
    dv.seg = labels.map(function (x) {
      var b = h("button", { type: "button", title: x[2], "aria-pressed": "false" }, icon(x[1]), h("span", { text: x[2] }));
      b.addEventListener("click", function () {
        dev.sub = x[0];
        renderDevelopers();
        var t = dv.tables[x[0]];
        if (!dv.loaded[x[0]]) { dv.loaded[x[0]] = true; t.reload(); }
      });
      return b;
    });
    dv.loaded = { developers: true };

    function chips(list, onPick) {
      return list.map(function (it) {
        var b = h("button", { "class": "chip", type: "button", "aria-pressed": "false", text: it[1] });
        b.addEventListener("click", function () { onPick(it[0]); });
        b.dataset.value = String(it[0]);
        return b;
      });
    }
    function refreshBtn() {
      return h("button", { "class": "btn icon", type: "button", title: "Refresh", "aria-label": "Refresh", onclick: function () { afterDevChange(); } }, icon("refresh"));
    }
    function searchBox(label, placeholder, get, set, table) {
      var input = h("input", { type: "search", placeholder: placeholder, "aria-label": label, value: get(), autocomplete: "off", maxlength: 64 });
      var go = debounce(function () { table.reset(); }, 300);
      input.addEventListener("input", function () { set(input.value.trim()); go(); });
      return input;
    }

    // -- developers
    dv.devTable = OSSTable.create({
      id: "developers", defaultSort: { key: "created", dir: "desc" }, columns: devColumns(),
      empty: function () { return empty("code"); },
      load: function (q) {
        return api("/v1/admin/developers" + qs(Object.assign({ status: dev.status, search: dev.search }, pageParams(q)))).then(function (r) {
          return { rows: r.developers, total: r.total };
        });
      },
      onError: showError
    });
    dv.statusChips = chips([["", "All"], ["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["suspended", "Suspended"]], function (v) {
      dev.status = v; renderDevelopers(); dv.devTable.reset();
    });
    var devSearch = searchBox("Search developers", "Email or note", function () { return dev.search; }, function (v) { dev.search = v; }, dv.devTable);

    // -- games
    dv.gameTable = OSSTable.create({
      id: "games", defaultSort: { key: "created", dir: "desc" }, columns: gameColumns(),
      empty: function () { return empty("game"); },
      load: function (q) {
        return api("/v1/admin/games" + qs(Object.assign({ developerId: dev.gameDevId, search: dev.gameQuery }, pageParams(q)))).then(function (r) {
          dev.defaults = r.defaults || null;
          return { rows: r.games, total: r.total };
        });
      },
      onError: showError
    });
    dv.gameDev = h("select", { "aria-label": "Developer", title: "Developer" });
    dv.gameDev.addEventListener("change", function () { dev.gameDevId = dv.gameDev.value; dv.gameTable.reset(); });
    var gameSearch = searchBox("Search games", "Game id, name, developer", function () { return dev.gameQuery; }, function (v) { dev.gameQuery = v; }, dv.gameTable);

    // -- audit
    dv.auditTable = OSSTable.create({
      id: "audit", defaultSort: { key: "at", dir: "desc" }, defaultSize: 50, columns: auditColumns(),
      empty: function () { return empty("inbox"); },
      load: function (q) {
        var a = dev.auditFilter;
        return api("/v1/admin/audit" + qs(Object.assign({ developerId: a.developerId, developer: a.developer, gameId: a.gameId, action: a.action, q: a.q, range: a.range === "all" ? "" : a.range }, pageParams(q)))).then(function (r) {
          return { rows: r.entries, total: r.total };
        });
      },
      onError: showError
    });
    dv.auditDev = h("select", { "aria-label": "Developer", title: "Developer" });
    dv.auditDev.addEventListener("change", function () { dev.auditFilter.developerId = dv.auditDev.value; dv.auditTable.reset(); });
    function auditInput(label, placeholder, key) {
      var input = h("input", { type: "search", placeholder: placeholder, "aria-label": label, autocomplete: "off", maxlength: 64 });
      var go = debounce(function () { dv.auditTable.reset(); }, 300);
      input.addEventListener("input", function () { dev.auditFilter[key] = input.value.trim(); go(); });
      return input;
    }
    dv.rangeChips = chips([["1h", "1 h"], ["24h", "24 h"], ["7d", "7 d"], ["all", "All"]], function (v) {
      dev.auditFilter.range = v; renderDevelopers(); dv.auditTable.reset();
    });

    dv.tables = { developers: dv.devTable, games: dv.gameTable, audit: dv.auditTable };
    dv.bars = {
      developers: h("div", { "class": "toolbar tight" }, dv.statusChips, devSearch, refreshBtn()),
      games: h("div", { "class": "toolbar tight" }, gameSearch, h("label", { "class": "field-inline" }, icon("code"), dv.gameDev), refreshBtn()),
      audit: h("div", { "class": "toolbar tight" }, h("label", { "class": "field-inline" }, icon("code"), dv.auditDev),
        auditInput("Developer email", "Developer email", "developer"), auditInput("Game id", "Game id", "gameId"),
        auditInput("Action", "Action, e.g. key.", "action"), auditInput("Search", "Search", "q"), dv.rangeChips, refreshBtn())
    };
    dv.holders = {};
    dv.subs.forEach(function (name) {
      dv.holders[name] = h("div", { "class": "card" }, dv.tables[name].el);
    });
    root.appendChild(h("div", { "class": "toolbar" }, h("div", { "class": "seg", role: "group", "aria-label": "Section" }, dv.seg), dv.bars.developers, dv.bars.games, dv.bars.audit));
    dv.subs.forEach(function (name) { root.appendChild(dv.holders[name]); });
    syncDevSelect(dv.gameDev, "All developers");
    syncDevSelect(dv.auditDev, "All developers");
    renderDevelopers();
  }

  function renderDevelopers() {
    if (!dv.holders) return;
    dv.subs.forEach(function (name, i) {
      dv.seg[i].setAttribute("aria-pressed", String(name === dev.sub));
      dv.bars[name].hidden = name !== dev.sub;
      dv.holders[name].hidden = name !== dev.sub;
    });
    dv.statusChips.forEach(function (c) { c.setAttribute("aria-pressed", String(c.dataset.value === dev.status)); });
    dv.rangeChips.forEach(function (c) { c.setAttribute("aria-pressed", String(c.dataset.value === dev.auditFilter.range)); });
  }

  // -- developers: columns and actions
  function numCol(key, ic, title) {
    return { key: key, label: icon(ic), title: title, className: "num", sort: true, firstDir: "desc", render: function (r) { return num(r[key]); } };
  }
  function devColumns() {
    return [
      { key: "email", label: "Email", sort: true, render: function (d) {
          return [h("div", { "class": "name", text: d.email }), d.note ? h("div", { "class": "sub", title: d.note, text: d.note }) : null,
            d.resetCodeActive ? h("div", { "class": "sub", text: "reset code active" }) : null];
        } },
      { key: "status", label: "Status", sort: true, render: function (d) { return badge(d.status); } },
      numCol("games", "game", "Games"), numCol("servers", "server", "Registered servers"), numCol("players", "users", "Players"),
      { key: "clients", label: icon("plug"), title: "Relay clients now", className: "num", render: function (d) { return num(d.clients); } },
      { key: "created", label: "Created", sort: true, render: function (d) { return when(d.createdAt); } },
      { key: "decided", label: "Decided", sort: true, render: function (d) { return when(d.decidedAt); } },
      { key: "actions", label: "", render: devActions }
    ];
  }
  function devActions(d) {
    var acts = [];
    if (d.status !== "approved") acts.push(actionBtn("check", "Approve", "ok", function () { decide(d, "approve"); }));
    if (d.status === "pending") acts.push(actionBtn("x", "Reject", "danger", function () { decide(d, "reject"); }));
    if (d.status === "approved") acts.push(actionBtn("pause", "Suspend", "danger", function () { decide(d, "suspend"); }));
    acts.push(actionBtn("key", "Reset password", "", function () { resetPassword(d); }));
    acts.push(h("button", {
      "class": "btn sm danger", type: "button", title: "Delete this developer and all of their data", "aria-label": "Delete developer",
      onclick: function () { deleteDeveloper(d); }
    }, icon("trash"), h("span", { text: "Delete" })));
    return h("div", { "class": "row end" }, acts);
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
        afterDevChange();
      });
    }).catch(showError);
  }

  function deleteDeveloper(d) {
    formDialog({
      title: "Delete developer", icon: "trash", danger: true, text: "Permanently delete " + d.email + "?",
      hint: "This removes the developer and their " + num(d.games) + " games, and for every game all players, scores, saves, achievements, keys, installs and registered servers. " +
        "Browsers connected through the relay are disconnected. It cannot be undone. The audit log keeps a record.",
      fields: [{ name: "confirm", label: "Type the developer email to confirm", type: "text", maxlength: 254, placeholder: d.email }],
      validate: function (v) { return v.confirm.toLowerCase() === d.email.toLowerCase() ? "" : "The email does not match."; }
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/developers/" + d.id, { method: "DELETE", body: { confirm: vals.confirm } }).then(function (r) {
        toast("Deleted " + d.email + " (" + num(r.games) + " games)");
        afterDevChange();
      });
    }).catch(showError);
  }

  function resetPassword(d) {
    formDialog({
      title: "Reset password", icon: "key", text: d.email,
      hint: "Creates a one-time reset code that is valid for 1 hour. Their current password keeps working until the code is used."
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/developers/" + d.id + "/reset-password", { method: "POST" }).then(function (r) {
        loadDevList(); reloadDev();
        return codeDialog(r);
      });
    }).catch(showError);
  }

  /** Shows the one-time code (only here, only now) with a copy button. */
  function codeDialog(r) {
    var dlg = $("#form-dlg"), form = $("#form-dlg-form");
    clear(form);
    form.appendChild(h("div", { "class": "dlg-title" }, icon("key"), h("b", { text: "Reset code" })));
    form.appendChild(h("p", { text: r.email }));
    var copyBtn = h("button", { "class": "btn sm", type: "button", title: "Copy code", "aria-label": "Copy code" }, icon("copy"));
    copyBtn.addEventListener("click", function () { copy(r.code); toast("Code copied"); });
    form.appendChild(h("div", { "class": "secret" }, h("code", { "class": "reset-code", text: r.code }), copyBtn));
    form.appendChild(h("p", { "class": "muted small", text: "Shown only now. Single use, valid until " + when(r.expiresAt) + ". Send it to the developer by a trusted channel, not in a public chat. They use it with their email and a new password (at least 10 characters) in the developer password reset." }));
    var ok = h("button", { "class": "btn primary", type: "submit", value: "ok", title: "Done", "aria-label": "Done" }, icon("check"));
    form.appendChild(h("div", { "class": "row end" }, ok));
    form.onsubmit = null;
    return new Promise(function (resolve) {
      dlg.addEventListener("close", function onClose() { dlg.removeEventListener("close", onClose); clear(form); resolve(); });
      dlg.returnValue = "cancel";
      dlg.showModal();
      ok.focus();
    });
  }

  // -- games: columns and actions
  function gameAction(g, action) {
    var on = action === "activate";
    formDialog({
      title: on ? "Activate" : "Suspend", icon: on ? "play" : "pause", danger: !on, text: g.name + "  " + g.id,
      hint: on ? "" : "Its servers and players are refused until it is activated."
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/games/" + encodeURIComponent(g.id) + "/" + action, { method: "POST" }).then(function () {
        toast((on ? "Activated: " : "Suspended: ") + g.name);
        reloadDev();
      });
    }).catch(showError);
  }

  function toggleManaged(g) {
    var on = !g.managedAllowed;
    formDialog({
      title: on ? "Allow managed servers" : "Stop managed servers", icon: "plug", danger: true, text: g.name + "  " + g.id,
      hint: on ? "This developer can upload a server program that your runner executes. Allow only developers you trust."
        : "Running rooms of this game are closed."
    }).then(function (vals) {
      if (!vals) return;
      return api("/v1/admin/games/" + encodeURIComponent(g.id) + "/hosting", { method: "PUT", body: { managedAllowed: on } }).then(function () {
        toast((on ? "Managed servers allowed: " : "Managed servers stopped: ") + g.name);
        reloadDev();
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
        reloadDev();
      });
    }).catch(showError);
  }

  function gameColumns() {
    return [
      { key: "id", label: "Game", sort: true, render: function (g) {
          return h("div", { "class": "row center" }, h("span", { "class": "mono", text: g.id }),
            actionBtn("copy", "Copy id", "", function () { copy(g.id); toast("Copied " + g.id); }));
        } },
      { key: "name", label: "Name", sort: true, render: function (g) {
          return h("button", { "class": "linkbtn", type: "button", title: "Open game", onclick: function () { openGame(g.id); }, text: g.name });
        } },
      { key: "developer", label: "Developer", sort: true, render: function (g) {
          return [g.developer ? h("div", { text: g.developer.email || "-" }) : h("span", { "class": "muted", text: "-" }),
            g.developer && g.developer.status && g.developer.status !== "approved" ? h("div", { "class": "sub", text: g.developer.status }) : null];
        } },
      { key: "status", label: "Status", sort: true, render: function (g) { return badge(g.status); } },
      { key: "servers", label: icon("server"), title: "Servers used / limit", className: "num", sort: true, firstDir: "desc", render: function (g) { return limit2(g.usage.servers, g.quotas.maxServers); } },
      { key: "players", label: icon("users"), title: "Players used / limit", className: "num", sort: true, firstDir: "desc", render: function (g) { return limit2(g.usage.players, g.quotas.maxPlayers); } },
      { key: "saveBytes", label: icon("disk"), title: "Save data used / limit", className: "num", sort: true, firstDir: "desc", render: function (g) { return bytes(g.usage.saveBytes) + " / " + bytes(g.quotas.maxSaveBytesTotal); } },
      { key: "requests", label: icon("req"), title: "Requests this minute / limit", className: "num", render: function (g) { return limit2(g.usage.requestsThisMinute, g.quotas.requestsPerMinute); } },
      { key: "actions", label: "", render: function (g) {
          return h("div", { "class": "row end" },
            actionBtn("open", "Game details", "", function () { openGame(g.id); }),
            actionBtn("server", "Servers", "", function () { setGameFilter(g.id, "servers"); }),
            actionBtn("users", "Clients", "", function () { setGameFilter(g.id, "clients"); }),
            actionBtn("edit", "Edit quotas", "", function () { editQuotas(g); }),
            actionBtn("plug", g.managedAllowed ? "Managed servers: allowed (click to stop)" : "Managed servers: off (click to allow)",
              g.managedAllowed ? "ok" : "", function () { toggleManaged(g); }),
            g.status === "active"
              ? actionBtn("pause", "Suspend", "danger", function () { gameAction(g, "suspend"); })
              : actionBtn("play", "Activate", "ok", function () { gameAction(g, "activate"); }));
        } }
    ];
  }

  // -- audit: columns
  function detailText(d) {
    if (d === null || d === undefined || d === "") return "";
    if (typeof d !== "object") return String(d);
    return Object.keys(d).filter(function (k) { return d[k] !== "" && d[k] !== null && d[k] !== undefined; }).map(function (k) {
      var v = d[k];
      return k + ": " + (typeof v === "object" ? JSON.stringify(v) : String(v));
    }).join(", ");
  }
  function auditColumns() {
    return [
      { key: "at", label: "Time", sort: true, firstDir: "desc", className: "nowrap", render: function (e) { return when(e.at); } },
      { key: "developer", label: "Developer", sort: true, render: function (e) {
          if (!e.developerEmail) return h("span", { "class": "muted", text: "-" });
          var gone = e.developerId && devList.length && !devList.some(function (d) { return d.id === e.developerId; });
          return [h("div", { text: e.developerEmail }), gone ? h("div", { "class": "sub", text: "deleted" }) : null];
        } },
      { key: "actor", label: "Actor", sort: true, render: function (e) { return e.actor; } },
      { key: "action", label: "Action", sort: true, className: "mono", render: function (e) { return e.action; } },
      { key: "target", label: "Target", sort: true, className: "mono", render: function (e) { return e.target || "-"; } },
      { key: "detail", label: "Detail", render: function (e) {
          var full = detailText(e.detail);
          return h("div", { "class": "sub clip", title: full, text: full.length > 120 ? full.slice(0, 117) + "..." : full });
        } }
    ];
  }

  // ---- hosted mode: game detail view (operator, read-only) -------------------------------------------
  // Reached from the Games table (#game/<id>). Same data a developer sees in their game manager.
  var gv = { id: "", built: "", tables: {}, cards: null, search: "" };

  function stat(label, value, sub) {
    return h("div", { "class": "card kpi" },
      h("div", { "class": "label", text: label }),
      h("div", { "class": "value", text: value }),
      sub ? h("div", { "class": "muted small", text: sub }) : null);
  }
  function section(ic, title, body, tools) {
    return h("section", { "class": "card" }, h("div", { "class": "section-head" }, h("h3", {}, icon(ic), title), tools || null), body);
  }
  function gamePath(suffix) { return "/v1/admin/games/" + encodeURIComponent(gv.id) + suffix; }

  function openGame(id) {
    gv.id = id;
    selectView("game");
  }

  function enterGame() {
    if (gv.built === gv.id) { reloadGame(false); return; }
    gv.built = gv.id;
    gv.tables = {};
    var root = clear($("#view-game"));
    var back = h("button", { "class": "btn", type: "button", title: "Back to games", "aria-label": "Back to games", onclick: function () { dev.sub = "games"; renderDevelopers(); selectView("developers"); } }, icon("back"));
    var refreshBtn = h("button", { "class": "btn icon", type: "button", title: "Refresh", "aria-label": "Refresh", onclick: function () { reloadGame(true); } }, icon("refresh"));
    gv.title = h("div", { "class": "game-title" }, h("span", { "class": "mono muted", text: gv.id }));
    root.appendChild(h("div", { "class": "toolbar game-head" }, back, gv.title, refreshBtn));
    gv.cards = h("div", { "class": "grid kpis" });
    root.appendChild(gv.cards);

    function make(id, columns, suffix, pick, extra) {
      var t = OSSTable.create(Object.assign({
        id: "game-" + id, columns: columns, compact: true,
        load: function (q) {
          return api(gamePath(suffix) + qs(Object.assign({}, pageParams(q), id === "players" ? { search: gv.search } : {}))).then(function (r) { return { rows: r[pick], total: r.total }; });
        },
        onError: gameError
      }, extra));
      gv.tables[id] = t;
      return t;
    }
    var search = h("input", { type: "search", placeholder: "Search players", "aria-label": "Search players", autocomplete: "off", maxlength: 64 });
    var go = debounce(function () { gv.tables.players.reset(); }, 300);
    search.addEventListener("input", function () { gv.search = search.value.trim(); go(); });

    root.appendChild(h("div", { "class": "stack" },
      section("users", "Players", make("players", gamePlayerColumns(), "/players", "items", { defaultSort: { key: "lastSeenAt", dir: "desc" }, empty: function () { return empty("users"); } }).el, search),
      section("server", "Servers", make("servers", gameServerColumns(), "/servers", "items", { defaultSort: { key: "lastHeartbeat", dir: "desc" }, empty: function () { return empty("server"); } }).el),
      section("plug", "Clients now", make("clients", gameClientColumns(), "/clients", "items", { defaultSort: { key: "since", dir: "desc" }, empty: function () { return empty("plug"); } }).el),
      section("key", "Keys", (function () {
        var t = OSSTable.create({ id: "game-keys", columns: gameKeyColumns(), compact: true, defaultSort: { key: "createdAt", dir: "asc" }, empty: function () { return empty("key"); } });
        gv.tables.keys = t;
        return t.el;
      })()),
      section("shield", "Audit", make("audit", gameAuditColumns(), "/audit", "items", { defaultSort: { key: "at", dir: "desc" }, defaultSize: 25, empty: function () { return empty("inbox"); } }).el)));
    reloadGame(true);
  }

  function gameError(err) {
    if (err && err.status === 404) { toast("That game no longer exists."); dev.sub = "games"; renderDevelopers(); selectView("developers"); return; }
    showError(err);
  }

  /** full = also players, keys and audit (on open and Refresh); the 5 s poll only updates the cards, servers and clients. */
  function reloadGame(full) {
    if (!gv.id || !gv.cards) return Promise.resolve();
    var jobs = [api(gamePath("/overview")).then(renderGameCards).catch(gameError)];
    ["servers", "clients"].forEach(function (k) { if (gv.tables[k]) jobs.push(gv.tables[k].reload()); });
    if (full) {
      ["players", "audit"].forEach(function (k) { if (gv.tables[k]) jobs.push(gv.tables[k].reload()); });
      jobs.push(api(gamePath("/keys")).then(function (r) { gv.tables.keys.setRows(r.keys); }).catch(gameError));
    }
    return Promise.all(jobs);
  }

  function renderGameCards(o) {
    clear(gv.title);
    gv.title.appendChild(h("b", { "class": "name", text: o.game.name }));
    gv.title.appendChild(h("span", { "class": "mono muted", text: o.game.id }));
    gv.title.appendChild(badge(o.game.status));
    var p = o.players, q = o.quotas, u = o.usage;
    clear(gv.cards);
    [
      stat("Players", num(p.total), num(p.new24h) + " new / " + num(p.seen24h) + " seen in 24 h"),
      stat("Online now", num(p.online5m), "seen in the last 5 min"),
      stat("Banned", num(p.banned), ""),
      stat("Servers", num(o.servers.live) + " / " + num(o.servers.registered), num(o.servers.playersOnServers) + " players on live servers"),
      stat("Relay clients", num(o.relay.clientsNow), ""),
      stat("Saves", bytes(o.saves.bytes), num(o.saves.slots) + " slots, " + num(o.saves.players) + " players"),
      stat("Achievements", num(o.achievements.defined), num(o.achievements.unlocked) + " unlocked"),
      stat("Leaderboards", num(o.leaderboards.boards), num(o.leaderboards.entries) + " entries"),
      stat("Quota", limit2(u.players, q.maxPlayers), "players; servers " + limit2(u.servers, q.maxServers) + "; saves " + bytes(u.saveBytes) + " / " + bytes(q.maxSaveBytesTotal) + "; " + limit2(u.requestsThisMinute, q.requestsPerMinute) + " req/min")
    ].forEach(function (c) { gv.cards.appendChild(c); });
  }

  function gamePlayerColumns() {
    return [
      { key: "displayName", label: "Player", sort: true, render: function (r) {
          return [h("span", { "class": "state " + (r.online ? "open" : "stale") }, h("i"), h("span", { "class": "name", text: r.displayName })), h("div", { "class": "sub", text: r.id })];
        } },
      { key: "createdAt", label: "Joined", sort: true, firstDir: "desc", className: "num", render: function (r) { return ago(r.createdAt, data && data.now); } },
      { key: "lastSeenAt", label: "Seen", sort: true, firstDir: "desc", className: "num", render: function (r) { return ago(r.lastSeenAt, data && data.now); } },
      { key: "providers", label: "Linked", render: function (r) { return r.providers.length ? r.providers.join(", ") : "-"; } },
      { key: "saveSlots", label: "Saves", sort: true, firstDir: "desc", className: "num", render: function (r) { return num(r.saveSlots); } },
      { key: "scores", label: "Scores", sort: true, firstDir: "desc", className: "num", render: function (r) { return num(r.scores); } },
      { key: "achievements", label: "Unlocked", sort: true, firstDir: "desc", className: "num", render: function (r) { return num(r.achievementsUnlocked); } },
      { key: "bannedAt", label: "Banned", sort: true, firstDir: "desc", render: function (r) { return r.banned ? badge("suspended") : ""; } }
    ];
  }
  function gameServerColumns() {
    return [
      { key: "status", label: "State", sort: true, render: function (s) { return h("span", { "class": "state " + (s.status === "live" ? s.state : "stale"), title: s.status }, h("i")); } },
      { key: "name", label: "Name", sort: true, render: function (s) { return h("div", { "class": "name", text: s.name }); } },
      { key: "map", label: "Map", sort: true, render: function (s) { return [h("div", { text: s.map || "-" }), h("div", { "class": "sub", text: s.mode || "" })]; } },
      { key: "players", label: "Players", sort: true, firstDir: "desc", className: "num", render: function (s) { return s.players + " / " + s.maxPlayers; } },
      { key: "region", label: "Region", sort: true, render: function (s) { return s.region; } },
      { key: "version", label: "Ver", sort: true, className: "mono", render: function (s) { return s.version; } },
      { key: "connectUrl", label: "Connect", className: "mono", render: function (s) { return s.connectUrl; } },
      { key: "keyName", label: "Key", render: function (s) { return s.keyName || "-"; } },
      { key: "lastHeartbeat", label: "Beat", sort: true, firstDir: "desc", className: "num", render: function (s) { return dur(s.heartbeatAgeSeconds); } }
    ];
  }
  function gameClientColumns() {
    return [
      { key: "ip", label: "IP", sort: true, className: "mono", render: function (c) { return c.ip; } },
      { key: "origin", label: "Origin", className: "mono", render: function (c) { return host(c.origin) || "-"; } },
      { key: "server", label: "Server", render: function (c) { return [h("div", { "class": "name", text: c.serverName || "?" }), h("div", { "class": "sub", text: c.target })]; } },
      { key: "since", label: "Time", sort: true, firstDir: "desc", className: "num", render: function (c) { return ago(c.since, data && data.now); } },
      { key: "bytesUp", label: "Up", sort: true, firstDir: "desc", className: "num", render: function (c) { return bytes(c.bytesUp); } },
      { key: "bytesDown", label: "Down", sort: true, firstDir: "desc", className: "num", render: function (c) { return bytes(c.bytesDown); } }
    ];
  }
  function gameKeyColumns() {
    return [
      { key: "name", label: "Name", sort: true, render: function (k) { return k.name; } },
      { key: "kind", label: "Kind", sort: true, render: function (k) { return k.kind; } },
      { key: "prefix", label: "Prefix", className: "mono", render: function (k) { return k.prefix + "..."; } },
      { key: "state", label: "State", sort: true, render: function (k) { return h("span", { "class": "badge " + (k.state === "active" ? "active" : k.state === "revoked" ? "rejected" : "pending"), text: k.state }); } },
      { key: "createdAt", label: "Created", sort: true, render: function (k) { return when(k.createdAt); } },
      { key: "lastUsedAt", label: "Last used", sort: true, render: function (k) { return when(k.lastUsedAt); } }
    ];
  }
  function gameAuditColumns() {
    return [
      { key: "at", label: "Time", sort: true, firstDir: "desc", className: "nowrap", render: function (e) { return when(e.at); } },
      { key: "actor", label: "Actor", sort: true, render: function (e) { return e.actor; } },
      { key: "action", label: "Action", sort: true, className: "mono", render: function (e) { return e.action; } },
      { key: "target", label: "Target", sort: true, className: "mono", render: function (e) { return e.target || "-"; } },
      { key: "detail", label: "Detail", render: function (e) {
          var full = detailText(e.detail);
          return h("div", { "class": "sub clip", title: full, text: full.length > 120 ? full.slice(0, 117) + "..." : full });
        } }
    ];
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
