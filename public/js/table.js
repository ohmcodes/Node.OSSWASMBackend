/* Shared table helper for the admin dashboard: sortable column headers (arrow + aria-sort), paging (10/25/50/100,
   prev/next, "page x of y", total), stable sorting, and sort + page size remembered per table in sessionStorage.
   Two modes:
     client  - give it all rows with setRows(rows); sorting and paging happen in the browser (small lists).
     server  - give it load({limit, offset, sort, dir}) returning a promise of {rows, total}; sorting and paging happen
               in the API (large lists). Columns then name the API sort key in `sort`.
   Everything from the API is written with textContent, never as markup. */
(function () {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  var PAGE_SIZES = [10, 25, 50, 100];

  function el(tag, attrs) {
    var node = document.createElement(tag);
    for (var k in attrs || {}) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === "text") node.textContent = v;
      else if (k.slice(0, 2) === "on") node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? "" : String(v));
    }
    for (var i = 2; i < arguments.length; i++) add(node, arguments[i]);
    return node;
  }
  function add(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) return child.forEach(function (c) { add(node, c); });
    node.appendChild(typeof child === "object" ? child : document.createTextNode(String(child)));
  }
  function svg(path) {
    var s = document.createElementNS(SVG, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("class", "ic");
    var p = document.createElementNS(SVG, "path"); p.setAttribute("d", path); s.appendChild(p);
    return s;
  }
  var ARROW_UP = "M12 19V5M6 11l6-6 6 6";
  var ARROW_DOWN = "M12 5v14M6 13l6 6 6-6";
  var ARROW_BOTH = "M8 9l4-4 4 4M8 15l4 4 4-4";
  var CHEV_L = "M15 6l-6 6 6 6";
  var CHEV_R = "M9 6l6 6-6 6";

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }

  function load(id) {
    try { return JSON.parse(sessionStorage.getItem("oss.table." + id) || "null") || {}; } catch (e) { return {}; }
  }
  function save(id, state) {
    try { sessionStorage.setItem("oss.table." + id, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }

  function compare(a, b) {
    var an = a === null || a === undefined || a === "", bn = b === null || b === undefined || b === "";
    if (an || bn) return an && bn ? 0 : an ? 1 : -1; // empty values always last (before direction is applied)
    if (typeof a === "number" && typeof b === "number") return a - b;
    if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  }

  function create(opts) {
    var columns = opts.columns;
    var serverMode = typeof opts.load === "function";
    var saved = load(opts.id);
    var state = {
      sort: saved.sort, dir: saved.dir === "asc" || saved.dir === "desc" ? saved.dir : null,
      size: PAGE_SIZES.indexOf(saved.size) >= 0 ? saved.size : (PAGE_SIZES.indexOf(opts.defaultSize) >= 0 ? opts.defaultSize : 25),
      page: 0
    };
    function column(key) { for (var i = 0; i < columns.length; i++) if (columns[i].key === key && columns[i].sort) return columns[i]; return null; }
    if (!column(state.sort)) {
      state.sort = opts.defaultSort ? opts.defaultSort.key : null;
      state.dir = opts.defaultSort ? opts.defaultSort.dir : null;
    }
    if (!state.dir) state.dir = "asc";

    var rows = [];      // client mode: all rows; server mode: the current page
    var total = 0;
    var seq = 0;
    var loaded = !serverMode && false;
    var wrap = el("div", { "class": "tbl-wrap" });
    var scroll = el("div", { "class": "scroll" });
    var pager = el("div", { "class": "pager" });
    wrap.appendChild(scroll); wrap.appendChild(pager);

    function remember() { save(opts.id, { sort: state.sort, dir: state.dir, size: state.size }); }

    function sortedRows() {
      var col = column(state.sort);
      if (!col) return rows;
      var pick = typeof col.sort === "function" ? col.sort : function (r) { return r[col.key]; };
      var sign = state.dir === "asc" ? 1 : -1;
      // decorate with the original index so equal values keep their order (stable on every engine)
      return rows.map(function (r, i) { return { r: r, i: i, v: pick(r) }; }).sort(function (x, y) {
        var xe = x.v === null || x.v === undefined || x.v === "", ye = y.v === null || y.v === undefined || y.v === "";
        if (xe || ye) return xe && ye ? x.i - y.i : xe ? 1 : -1;
        return compare(x.v, y.v) * sign || x.i - y.i;
      }).map(function (x) { return x.r; });
    }

    function pageCount() { return Math.max(1, Math.ceil((serverMode ? total : rows.length) / state.size)); }
    function count() { return serverMode ? total : rows.length; }

    function header() {
      var tr = el("tr");
      columns.forEach(function (c) {
        var th = el("th", { "class": c.className || null, title: c.title || null, scope: "col" });
        var label = c.label;
        if (c.sort) {
          var active = state.sort === c.key;
          th.setAttribute("aria-sort", active ? (state.dir === "asc" ? "ascending" : "descending") : "none");
          var btn = el("button", { "class": "th-sort" + (active ? " on" : ""), type: "button", title: "Sort" + (c.title ? ": " + c.title : "") },
            el("span", { "class": "th-label" }, label), svg(active ? (state.dir === "asc" ? ARROW_UP : ARROW_DOWN) : ARROW_BOTH));
          btn.addEventListener("click", function () {
            if (state.sort === c.key) state.dir = state.dir === "asc" ? "desc" : "asc";
            else { state.sort = c.key; state.dir = c.firstDir || "asc"; }
            state.page = 0; remember(); changed();
          });
          th.appendChild(btn);
        } else add(th, label);
        tr.appendChild(th);
      });
      return el("thead", {}, tr);
    }

    function body(list) {
      var tbody = el("tbody");
      list.forEach(function (row) {
        var tr = el("tr", { "class": "trow" + (opts.rowClass ? " " + (opts.rowClass(row) || "") : "") });
        columns.forEach(function (c) {
          var td = el("td", { "class": c.className || null });
          var out = c.render ? c.render(row) : row[c.key];
          add(td, out === undefined ? "" : out);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
        var extra = opts.detail ? opts.detail(row) : null;
        if (extra) tbody.appendChild(el("tr", { "class": "detail" }, el("td", { colspan: columns.length }, extra)));
      });
      return tbody;
    }

    function render() {
      clear(scroll); clear(pager);
      var n = count();
      if (!n) {
        if (serverMode && !loaded) scroll.appendChild(opts.loading ? opts.loading() : el("div", { "class": "empty", text: "..." }));
        else scroll.appendChild(opts.empty ? opts.empty() : el("div", { "class": "empty", text: "Nothing here" }));
        pager.hidden = true;
        return;
      }
      var pages = pageCount();
      if (state.page > pages - 1) state.page = pages - 1;
      var list = serverMode ? rows : sortedRows().slice(state.page * state.size, (state.page + 1) * state.size);
      var table = el("table", { "class": "table" + (opts.compact ? " compact" : "") }, header(), body(list));
      scroll.appendChild(table);

      pager.hidden = false;
      var select = el("select", { "aria-label": "Rows per page", title: "Rows per page" });
      PAGE_SIZES.forEach(function (s) { select.appendChild(el("option", { value: s, text: String(s), selected: s === state.size })); });
      select.addEventListener("change", function () {
        state.size = Number(select.value); state.page = 0; remember(); changed();
      });
      var prev = el("button", { "class": "btn sm icon", type: "button", title: "Previous page", "aria-label": "Previous page", disabled: state.page <= 0 }, svg(CHEV_L));
      var next = el("button", { "class": "btn sm icon", type: "button", title: "Next page", "aria-label": "Next page", disabled: state.page >= pages - 1 }, svg(CHEV_R));
      prev.addEventListener("click", function () { if (state.page > 0) { state.page--; changed(); } });
      next.addEventListener("click", function () { if (state.page < pages - 1) { state.page++; changed(); } });
      add(pager, [
        el("span", { "class": "muted pager-total", text: n.toLocaleString() + (n === 1 ? " row" : " rows") }),
        el("span", { "class": "pager-gap" }),
        el("label", { "class": "pager-size" }, el("span", { "class": "muted", text: "Rows" }), select),
        prev,
        el("span", { "class": "pager-page", "aria-live": "polite", text: "Page " + (state.page + 1) + " of " + pages }),
        next]);
    }

    function fetchPage() {
      var my = ++seq;
      return opts.load({ limit: state.size, offset: state.page * state.size, sort: state.sort, dir: state.dir }).then(function (r) {
        if (my !== seq) return;
        rows = r.rows; total = r.total; loaded = true;
        if (total > 0 && state.page * state.size >= total) { state.page = pageCount() - 1; return fetchPage(); }
        render();
      }).catch(function (err) {
        if (my !== seq) return;
        if (opts.onError) opts.onError(err);
      });
    }
    function changed() { return serverMode ? fetchPage() : (render(), Promise.resolve()); }

    render();
    return {
      el: wrap,
      /** client mode: replace all rows (page, sort and size are kept). */
      setRows: function (list) { rows = list; loaded = true; render(); },
      /** server mode: fetch the current page again. */
      reload: function () { return fetchPage(); },
      /** server mode: back to page 1 (after a filter changed), then fetch. */
      reset: function () { state.page = 0; return serverMode ? fetchPage() : (render(), Promise.resolve()); },
      /** re-draw with the rows it already has (for example after a row was expanded). */
      redraw: render,
      state: state
    };
  }

  window.OSSTable = { create: create, PAGE_SIZES: PAGE_SIZES };
})();
