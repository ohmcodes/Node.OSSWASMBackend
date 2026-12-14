/* Public leaderboard page. Every value from the API goes in as text. */
(function () {
  "use strict";
  var game = location.pathname.split("/").filter(Boolean)[1] || "";
  var query = new URLSearchParams(location.search);
  var state = { board: query.get("board") || "", player: query.get("player") || "", search: "", offset: 0 };
  var $ = function (id) { return document.getElementById(id); };

  function cell(row, text, className) {
    var td = document.createElement("td");
    td.textContent = text;
    if (className) td.className = className;
    row.appendChild(td);
  }

  function draw(data) {
    document.title = data.game + " - Leaderboard";
    $("title").textContent = data.game + " leaderboard";
    state.board = data.board;
    var select = $("board");
    select.hidden = data.boards.length < 2;
    select.textContent = "";
    data.boards.forEach(function (b) {
      var option = document.createElement("option");
      option.value = option.textContent = b;
      option.selected = b === data.board;
      select.appendChild(option);
    });
    $("you").hidden = !data.you;
    if (data.you) $("you").textContent = "Your rank: #" + data.you.rank + " with " + data.you.score.toLocaleString() + " (" + data.you.displayName + ")";
    var rows = $("rows");
    rows.textContent = "";
    data.entries.forEach(function (e) {
      var tr = document.createElement("tr");
      if (e.you) tr.className = "you";
      cell(tr, "#" + e.rank);
      cell(tr, e.displayName);
      cell(tr, e.score.toLocaleString(), "num");
      cell(tr, new Date(e.updatedAt).toLocaleDateString(), "date");
      rows.appendChild(tr);
    });
    $("box").hidden = !data.entries.length;
    $("message").textContent = data.entries.length ? "" : state.search ? "No player with that name on this board." : "No scores yet.";
    $("range").textContent = data.total ? (data.offset + 1) + "-" + (data.offset + data.entries.length) + " of " + data.total : "";
    $("prev").disabled = data.offset === 0;
    $("next").disabled = data.offset + data.entries.length >= data.total;
    $("prev").onclick = function () { state.offset = Math.max(0, data.offset - data.pageSize); load(); };
    $("next").onclick = function () { state.offset = data.offset + data.pageSize; load(); };
  }

  var latest = 0;
  function load() {
    var ticket = ++latest;
    var params = new URLSearchParams({ offset: String(state.offset) });
    ["board", "player", "search"].forEach(function (k) { if (state[k]) params.set(k, state[k]); });
    fetch("/public/leaderboards/" + encodeURIComponent(game) + "?" + params, { credentials: "omit" })
      .then(function (res) { return res.json().then(function (body) { return { ok: res.ok, body: body }; }); })
      .then(function (res) {
        if (ticket !== latest) return; // a newer request is on its way
        if (res.ok) draw(res.body);
        else $("message").textContent = res.body.message || "Could not load the leaderboard.";
      })
      .catch(function () { if (ticket === latest) $("message").textContent = "Could not load the leaderboard."; });
  }

  $("filters").addEventListener("submit", function (e) {
    e.preventDefault();
    state.search = $("search").value.trim();
    state.offset = 0;
    load();
  });
  $("board").addEventListener("change", function () {
    state.board = $("board").value;
    state.offset = 0;
    load();
  });
  load();
})();
