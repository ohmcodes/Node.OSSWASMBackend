// Mode toggle, accent dropdown, image lightbox. No dependencies.
(function () {
  var root = document.documentElement;

  function systemDark() {
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }
  function isDark() {
    var t = root.dataset.theme;
    return t === 'dark' || (t !== 'light' && systemDark());
  }
  function save(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }

  var toggle = document.getElementById('mode-toggle');
  if (toggle) {
    toggle.addEventListener('click', function () {
      var next = isDark() ? 'light' : 'dark';
      root.dataset.theme = next;
      save('oss-theme', next);
    });
  }

  var menus = document.querySelectorAll('.menu');
  function closeMenus(except) {
    menus.forEach(function (m) { if (m !== except) m.open = false; });
  }
  document.querySelectorAll('button.accent-option').forEach(function (btn) {
    btn.addEventListener('click', function () {
      root.dataset.accent = btn.dataset.accent;
      save('oss-accent', btn.dataset.accent);
      closeMenus();
    });
  });
  document.addEventListener('click', function (e) {
    closeMenus(e.target.closest && e.target.closest('.menu'));
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeMenus();
  });

  // Lightbox for screenshots
  var dlg;
  document.addEventListener('click', function (e) {
    var img = e.target.closest && e.target.closest('img[data-lightbox]');
    if (!img || !window.HTMLDialogElement) return;
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.className = 'lightbox';
      dlg.innerHTML = '<img alt=""><button type="button" aria-label="Close">&times;</button>';
      dlg.addEventListener('click', function () { dlg.close(); });
      document.body.appendChild(dlg);
    }
    var big = dlg.querySelector('img');
    big.src = img.currentSrc || img.src;
    big.alt = img.alt;
    dlg.showModal();
  });
})();
