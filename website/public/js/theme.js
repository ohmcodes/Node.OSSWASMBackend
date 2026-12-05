// Runs in <head> before first paint so the saved theme never flashes.
(function () {
  try {
    var d = document.documentElement;
    var t = localStorage.getItem('oss-theme');
    var a = localStorage.getItem('oss-accent');
    if (t === 'light' || t === 'dark') d.dataset.theme = t;
    if (a) d.dataset.accent = a;
  } catch (e) {}
})();
