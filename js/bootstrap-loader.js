/* Carrega o módulo normal ou o bundle clássico usado somente em file://. */
(function () {
  var s = document.createElement('script');
  if (window.location.protocol === 'file:') {
    s.src = 'js/file-fallback.bundle.js';
  } else {
    s.type = 'module';
    s.src = 'js/main.js';
  }
  document.body.appendChild(s);
})();
