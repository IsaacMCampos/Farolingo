/* Inicialização clássica local: evita script inline na CSP do documento principal. */
(function () {
  try {
    var pref = localStorage.getItem('farolingo_theme_v1') || 'system';
    var isOled = pref === 'oled';
    var isDark =
      isOled ||
      pref === 'dark' ||
      (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    var root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    }
    if (isOled) {
      root.classList.add('oled');
      root.dataset.theme = 'oled';
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', '#000000');
    }
  } catch (e) {}
})();
