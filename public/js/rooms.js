/* Managed game servers: list, start, stop, change, start again, delete and live log. Shared by the operator dashboard and the developer portal.
   Every value from the API goes in as text. */
(function () {
  "use strict";

  function h(tag, attrs) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === "text") el.textContent = v;
      else if (k === "onclick") el.addEventListener("click", v);
      else el.setAttribute(k, v === true ? "" : v);
    });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) el.append(arguments[i]);
    return el;
  }
  /* The dashboard reports every successful POST as 201. */
  function fine(res) { return res.status >= 200 && res.status < 300; }
  function copy(text) { if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {}); }

  /** The log window: one per page, polls every 1.5 s while open. */
  var viewer = null;
  function openLog(call, base, room) {
    if (!viewer) {
      var title = h("b"), state = h("span", { "class": "muted small", role: "status" });
      var follow = h("input", { type: "checkbox", checked: true });
      var pre = h("pre", { "class": "logview", tabindex: "0" });
      var clearBtn = h("button", { "class": "btn sm danger", type: "button", text: "Clear", onclick: function () { viewer.clear(); } });
      var dlg = h("dialog", { "class": "confirm logdlg", "aria-label": "Server log" },
        h("div", { "class": "row between" }, title, h("button", { "class": "btn sm", type: "button", text: "Close", onclick: function () { dlg.close(); } })),
        pre,
        h("div", { "class": "row between" }, h("label", { "class": "check" }, follow, "Follow new lines"), state,
          h("div", { "class": "row end" },
            h("button", { "class": "btn sm", type: "button", text: "Copy all", onclick: function () { copy(pre.textContent); } }),
            h("button", { "class": "btn sm", type: "button", text: "Download", onclick: function () { viewer.download(); } }),
            clearBtn)));
      dlg.addEventListener("close", function () { clearTimeout(viewer.timer); viewer.open = null; });
      document.body.appendChild(dlg);
      viewer = { dlg: dlg, title: title, state: state, follow: follow, pre: pre, clearBtn: clearBtn, open: null, timer: 0 };
    }
    clearTimeout(viewer.timer);
    var session = viewer.open = { next: 0 };
    viewer.title.textContent = "Server " + room.code + " (" + room.gameId + ")";
    viewer.state.textContent = "Loading...";
    viewer.pre.textContent = "";
    viewer.follow.checked = true;
    var url = base + "/rooms/" + encodeURIComponent(room.id) + "/log";
    var armed = false;
    viewer.clearBtn.textContent = "Clear";
    viewer.download = function () {
      // Everything the backend holds, not only the lines still on screen.
      call("GET", url + "?after=0").then(function (res) {
        if (res.status !== 200) { viewer.state.textContent = (res.data && res.data.message) || "Could not read the log"; return; }
        var link = h("a", { href: URL.createObjectURL(new Blob([res.data.text], { type: "text/plain" })), download: "server-" + room.code + ".log" });
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
      });
    };
    viewer.clear = function () {
      if (!armed) { armed = true; viewer.clearBtn.textContent = "Click again to clear"; return; }
      armed = false;
      viewer.clearBtn.textContent = "Clear";
      call("DELETE", url).then(function (res) {
        if (fine(res)) viewer.pre.textContent = "";
        else viewer.state.textContent = (res.data && res.data.message) || "Could not clear the log";
      });
    };
    viewer.dlg.showModal();
    (function poll() {
      if (viewer.open !== session) return;
      call("GET", url + "?after=" + session.next).then(function (res) {
        if (viewer.open !== session) return;
        if (res.status !== 200) { viewer.state.textContent = (res.data && res.data.message) || "Could not read the log"; return; }
        if (res.data.next < session.next) viewer.pre.textContent = ""; // the backend restarted
        session.next = res.data.next;
        if (res.data.text) {
          viewer.pre.append(document.createTextNode(res.data.text));
          while (viewer.pre.childNodes.length > 500) viewer.pre.firstChild.remove();
          if (viewer.follow.checked) viewer.pre.scrollTop = viewer.pre.scrollHeight;
        }
        viewer.state.textContent = res.data.closed ? "This server has stopped." : session.next ? "Live" : "Waiting for the first lines...";
        if (!res.data.closed) viewer.timer = setTimeout(poll, 1500);
      }, function () { viewer.timer = setTimeout(poll, 5000); });
    })();
  }

  /** Launch parameters of a stopped server: one window per page. */
  var editor = null;
  function openEditor(call, base, room, done) {
    if (!editor) {
      var title = h("b"), state = h("p", { "class": "muted small", role: "status" });
      var args = h("input", { type: "text", maxlength: "1000", "aria-label": "Launch parameters", spellcheck: "false" });
      var keep = h("input", { type: "checkbox" });
      var dlg = h("dialog", { "class": "confirm", "aria-label": "Launch parameters" },
        title,
        h("label", { "class": "field" }, h("span", { text: "Launch parameters (empty = the default)" }), args),
        h("label", { "class": "check" }, keep, "Keep running when empty"),
        state,
        h("div", { "class": "row end" },
          h("button", { "class": "btn sm", type: "button", text: "Cancel", onclick: function () { dlg.close(); } }),
          h("button", { "class": "btn sm", type: "button", text: "Save", onclick: function () { editor.save(false); } }),
          h("button", { "class": "btn sm primary", type: "button", text: "Save and start", onclick: function () { editor.save(true); } })));
      document.body.appendChild(dlg);
      editor = { dlg: dlg, title: title, state: state, args: args, keep: keep };
    }
    var url = base + "/rooms/" + encodeURIComponent(room.id);
    editor.title.textContent = "Server " + room.code;
    editor.state.textContent = "";
    editor.args.value = room.launchArgs || "";
    editor.args.placeholder = room.launchArgs ? "" : room.effectiveArgs || "no default set";
    editor.keep.checked = !!room.keepRunning;
    editor.save = function (start) {
      function failed(res) { editor.state.textContent = (res.data && res.data.message) || "Could not save"; }
      call("PATCH", url, { launchArgs: editor.args.value.trim() || null, keepRunning: editor.keep.checked }).then(function (res) {
        if (!fine(res)) { failed(res); return; }
        if (!start) { editor.dlg.close(); done("Saved. Press Start to run " + room.code + " again."); return; }
        call("POST", url + "/restart").then(function (r) {
          if (!fine(r)) { failed(r); return; }
          editor.dlg.close(); done("Starting server " + room.code + "...");
        });
      });
    };
    editor.dlg.showModal();
  }

  /** options: call(method, path, body) -> Promise<{status, data}>, base, askGame (operator picks the game). */
  function panel(options) {
    var call = options.call, base = options.base;
    var msg = h("p", { "class": "muted small", role: "status" });
    var list = h("div", { "class": "rooms" });
    var game = h("input", { type: "text", value: "default", maxlength: "64", "aria-label": "Game ID" });
    var players = h("input", { type: "number", min: "1", max: "100", placeholder: "server default", "aria-label": "Max players" });
    var isPublic = h("input", { type: "checkbox", checked: true });
    var keep = h("input", { type: "checkbox", checked: true });
    var params = h("input", { type: "text", maxlength: "1000", placeholder: "no default set", "aria-label": "Launch parameters", spellcheck: "false" });
    var start = h("button", { "class": "btn primary", type: "submit", text: "Start server" });
    var form = h("form", { "class": "roomform" },
      options.askGame ? h("label", { "class": "field" }, h("span", { text: "Game" }), game) : null,
      h("label", { "class": "field" }, h("span", { text: "Max players" }), players),
      h("label", { "class": "field wide" }, h("span", { text: "Launch parameters (empty = the default)" }), params),
      h("label", { "class": "check" }, isPublic, "In the server list"),
      h("label", { "class": "check" }, keep, "Keep running when empty"),
      start);
    var arming = "", last = [], choices = "";

    /** Hosted operator: the typed Game ID becomes a list of the games that use managed servers. */
    function setGames(games) {
      var key = JSON.stringify(games);
      if (key === choices) return;
      choices = key;
      var select = h("select", { "aria-label": "Game" });
      games.forEach(function (g) { select.append(h("option", { value: g.id, text: g.name + " (" + g.id + ")" })); });
      if (games.some(function (g) { return g.id === game.value; })) select.value = game.value;
      game.replaceWith(select);
      game = select;
    }

    function note(text) { msg.textContent = text || ""; }
    function act(method, room, suffix, failure) {
      call(method, base + "/rooms/" + encodeURIComponent(room.id) + suffix).then(function (res) {
        note(fine(res) ? "" : (res.data && res.data.message) || failure);
        load();
      });
    }
    /** A button that has to be clicked twice. */
    function twice(room, name, label, run) {
      var key = name + room.id;
      return h("button", { "class": "btn sm danger", type: "button", text: arming === key ? "Click again to " + name : label, onclick: function () {
        if (arming !== key) { arming = key; draw(last); return; }
        arming = "";
        run();
      } });
    }
    function button(text, onclick) { return h("button", { "class": "btn sm", type: "button", text: text, onclick: onclick }); }
    function draw(rooms) {
      last = rooms;
      list.textContent = "";
      if (!rooms.length) list.append(h("p", { "class": "muted small", text: "No managed servers yet." }));
      rooms.forEach(function (r) {
        var off = r.status === "stopped" || r.status === "failed";
        var details = [r.status + (r.error ? ": " + r.error : "")];
        if (r.players !== null && r.players !== undefined) details.push(r.players + " / " + r.maxPlayers + " players");
        if (r.startedBy) details.push("started by " + r.startedBy);
        if (r.keepRunning) details.push("kept running");
        if (options.askGame) details.push(r.gameId);
        if (r.effectiveArgs) details.push((r.launchArgs ? "parameters: " : "default parameters: ") + r.effectiveArgs);
        list.append(h("div", { "class": "roomrow" },
          h("code", { text: r.code }),
          h("span", { "class": "muted small", text: details.join(" · ") }),
          h("div", { "class": "row end" },
            button("Copy code", function () { copy(r.code); note("Code " + r.code + " copied."); }),
            button("Log", function () { openLog(call, base, r); }),
            off ? button("Parameters", function () { openEditor(call, base, r, function (text) { note(text); load(); }); }) : null,
            off ? button("Start", function () { act("POST", r, "/restart", "Could not start it"); }) : null,
            off ? twice(r, "delete", "Delete", function () { act("DELETE", r, "", "Could not delete it"); })
              : twice(r, "stop", "Stop", function () { act("POST", r, "/stop", "Could not stop it"); }))));
      });
    }
    function load() {
      return call("GET", base + "/rooms").then(function (res) {
        if (res.status !== 200) { note((res.data && res.data.message) || "Could not load the servers"); return; }
        var d = res.data;
        if (d.games && options.askGame) setGames(d.games);
        start.disabled = !d.enabled || !d.runnerOnline || (!!d.games && !d.games.length);
        if (!d.available) note("Managed servers are off: the backend has no RUNNER_KEY.");
        else if (!d.enabled) note("Choose Managed servers as the server mode to start servers here.");
        else if (!d.runnerOnline) note("No server runner is online.");
        else if (/^(Managed servers are off|Choose Managed|No server runner)/.test(msg.textContent)) note("");
        params.placeholder = options.askGame && d.games ? "the game's default" : d.defaultLaunchArgs || "no default set";
        draw(d.rooms);
      });
    }
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var body = { public: isPublic.checked, keepRunning: keep.checked };
      if (options.askGame) body.gameId = game.value.trim() || "default";
      if (players.value) body.maxPlayers = Number(players.value);
      if (params.value.trim()) body.launchArgs = params.value.trim();
      call("POST", base + "/rooms", body).then(function (res) {
        note(res.status === 201 ? "Starting server " + res.data.code + "..." : (res.data && res.data.message) || "Could not start a server");
        load();
      });
    });
    return { el: h("div", null, form, msg, list), load: load };
  }

  window.OSSRooms = { panel: panel };
})();
