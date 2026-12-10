/* Managed game servers: list, start, stop and live log. Shared by the operator dashboard and the developer portal.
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
  function copy(text) { if (navigator.clipboard) navigator.clipboard.writeText(text).catch(function () {}); }

  /** The log window: one per page, polls every 1.5 s while open. */
  var viewer = null;
  function openLog(call, base, room) {
    if (!viewer) {
      var title = h("b"), state = h("span", { "class": "muted small", role: "status" });
      var follow = h("input", { type: "checkbox", checked: true });
      var pre = h("pre", { "class": "logview", tabindex: "0" });
      var dlg = h("dialog", { "class": "confirm logdlg", "aria-label": "Server log" },
        h("div", { "class": "row between" }, title, h("button", { "class": "btn sm", type: "button", text: "Close", onclick: function () { dlg.close(); } })),
        pre,
        h("div", { "class": "row between" }, h("label", { "class": "check" }, follow, "Follow new lines"), state,
          h("button", { "class": "btn sm", type: "button", text: "Copy all", onclick: function () { copy(pre.textContent); } })));
      dlg.addEventListener("close", function () { clearTimeout(viewer.timer); viewer.open = null; });
      document.body.appendChild(dlg);
      viewer = { dlg: dlg, title: title, state: state, follow: follow, pre: pre, open: null, timer: 0 };
    }
    clearTimeout(viewer.timer);
    var session = viewer.open = { next: 0 };
    viewer.title.textContent = "Server " + room.code + " (" + room.gameId + ")";
    viewer.state.textContent = "Loading...";
    viewer.pre.textContent = "";
    viewer.follow.checked = true;
    viewer.dlg.showModal();
    (function poll() {
      if (viewer.open !== session) return;
      call("GET", base + "/rooms/" + encodeURIComponent(room.id) + "/log?after=" + session.next).then(function (res) {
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

  /** options: call(method, path, body) -> Promise<{status, data}>, base, askGame (operator picks the game). */
  function panel(options) {
    var call = options.call, base = options.base;
    var msg = h("p", { "class": "muted small", role: "status" });
    var list = h("div", { "class": "rooms" });
    var game = h("input", { type: "text", value: "default", maxlength: "64", "aria-label": "Game ID" });
    var players = h("input", { type: "number", min: "1", max: "100", placeholder: "server default", "aria-label": "Max players" });
    var isPublic = h("input", { type: "checkbox", checked: true });
    var keep = h("input", { type: "checkbox", checked: true });
    var start = h("button", { "class": "btn primary", type: "submit", text: "Start server" });
    var form = h("form", { "class": "roomform" },
      options.askGame ? h("label", { "class": "field" }, h("span", { text: "Game" }), game) : null,
      h("label", { "class": "field" }, h("span", { text: "Max players" }), players),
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
    function stop(room) {
      if (arming !== room.id) { arming = room.id; draw(last); return; }
      arming = "";
      call("DELETE", base + "/rooms/" + encodeURIComponent(room.id)).then(function (res) {
        if (res.status !== 200) note((res.data && res.data.message) || "Could not stop it");
        load();
      });
    }
    function draw(rooms) {
      last = rooms;
      list.textContent = "";
      if (!rooms.length) list.append(h("p", { "class": "muted small", text: "No managed servers running." }));
      rooms.forEach(function (r) {
        var details = [r.status + (r.error ? ": " + r.error : "")];
        if (r.players !== null && r.players !== undefined) details.push(r.players + " / " + r.maxPlayers + " players");
        if (r.startedBy) details.push("started by " + r.startedBy);
        if (r.keepRunning) details.push("kept running");
        if (options.askGame) details.push(r.gameId);
        list.append(h("div", { "class": "roomrow" },
          h("code", { text: r.code }),
          h("span", { "class": "muted small", text: details.join(" · ") }),
          h("div", { "class": "row end" },
            h("button", { "class": "btn sm", type: "button", text: "Copy code", onclick: function () { copy(r.code); note("Code " + r.code + " copied."); } }),
            h("button", { "class": "btn sm", type: "button", text: "Log", onclick: function () { openLog(call, base, r); } }),
            r.status === "closed" ? null : h("button", { "class": "btn sm danger", type: "button", text: arming === r.id ? "Click again to stop" : "Stop", onclick: function () { stop(r); } }))));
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
        draw(d.rooms);
      });
    }
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var body = { public: isPublic.checked, keepRunning: keep.checked };
      if (options.askGame) body.gameId = game.value.trim() || "default";
      if (players.value) body.maxPlayers = Number(players.value);
      call("POST", base + "/rooms", body).then(function (res) {
        note(res.status === 201 ? "Starting server " + res.data.code + "..." : (res.data && res.data.message) || "Could not start a server");
        load();
      });
    });
    return { el: h("div", null, form, msg, list), load: load };
  }

  window.OSSRooms = { panel: panel };
})();
