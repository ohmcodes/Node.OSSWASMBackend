/* Runs in <head> before first paint so the page never flashes the wrong theme. */
(function () {
  var root = document.documentElement;
  var theme = null;
  var accent = null;
  try {
    theme = localStorage.getItem("oss.theme");
    accent = localStorage.getItem("oss.accent");
  } catch (e) { /* storage blocked: use defaults */ }
  if (theme !== "light" && theme !== "dark") {
    theme = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-accent", /^(cyan|violet|green|amber|rose)$/.test(accent || "") ? accent : "cyan");
})();
