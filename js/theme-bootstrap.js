/* Inicialização clássica local: evita script inline na CSP do documento principal. */
(function () {
  try {
    var pref = localStorage.getItem('farolingo_theme_v1') || 'system';
    var isDark =
      pref === 'dark' ||
      (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.documentElement.style.colorScheme = 'dark';
    }
  } catch (e) {}
})();
