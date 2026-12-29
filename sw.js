/**
 * ============================================================================
 * FAROLINGO — Service Worker Offline Completo (PWA)
 * Arquivo: sw.js
 * ============================================================================
 *
 * Estratégia Network-First com fallback completo para Cache:
 *   - Com internet ou servidor local (`localhost`): busca sempre a versão mais
 *     recente dos arquivos e atualiza o cache em segundo plano.
 *   - Sem internet: entrega imediatamente 100% dos módulos ES, CSS, ícones e
 *     motores locais (KaTeX, SQL.js, PDF.js) sem nunca devolver `text/html`
 *     no lugar de `.js`/`.wasm`/imagens.
 *   - Atualização suave: ativa imediatamente apenas quando não há SW anterior
 *     controlando a página, ou quando o usuário confirma `SKIP_WAITING`.
 */

const CACHE_NAME = 'farolingo-static-v35';

const PRECACHE_URLS = [
  './',
  './index.html',
  './google-auth-bridge.html',
  './manifest.json',
  './icons/farolingo.ico',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './css/vendor/katex.css',
  './css/tailwind.css',
  './css/base.css',
  './css/buttons.css',
  './css/animations.css',
  './css/math.css',
  './css/rich-content.css',
  './css/theme.css',
  './js/vendor/libs.js',
  './js/vendor/katex-css.js',
  './js/vendor/firebase.js',
  './js/vendor/pdfjs/pdf.min.js',
  './js/vendor/pdfjs/pdf.worker.min.js',
  './js/env.js',
  './js/main.js',
  './js/app.js',
  './js/api/helpers.js',
  './js/api/router.js',
  './js/api/storage.js',
  './js/api/routes/index.js',
  './js/api/routes/01-profile.js',
  './js/api/routes/02-session.js',
  './js/api/routes/03-review.js',
  './js/api/routes/04-card-creation.js',
  './js/api/routes/05-apkg-export.js',
  './js/api/routes/06-occlusion-cards.js',
  './js/api/routes/07-apkg-import.js',
  './js/api/routes/08-cards.js',
  './js/api/routes/09-sync.js',
  './js/api/routes/10-decks.js',
  './js/api/routes/11-card-delete.js',
  './js/api/routes/12-deck-delete.js',
  './js/api/routes/13-workload.js',
  './js/api/routes/14-study-tools.js',
  './js/api/routes/15-trash.js',
  './js/api/routes/16-materials.js',
  './js/api/routes/17-json-decks.js',
  './js/api/routes/18-anki-power.js',
  './js/apkg/apkg-export.js',
  './js/apkg/apkg-import.js',
  './js/apkg/apkg-utils.js',
  './js/core/ai-pack-parser.js',
  './js/core/anki-compat.js',
  './js/core/anki-power-features.js',
  './js/core/autogenerator.js',
  './js/core/card-fields.js',
  './js/core/document-extractor.js',
  './js/core/exam-planner.js',
  './js/core/fsrs.js',
  './js/core/json-deck-importer.js',
  './js/core/master-prompt.js',
  './js/core/materials-tree.js',
  './js/core/math-text.js',
  './js/core/mental-speed-engine.js',
  './js/core/smart-hints.js',
  './js/core/state-merge.js',
  './js/core/study-analytics.js',
  './js/core/trash-bin.js',
  './js/core/vacation-mode.js',
  './js/core/workload-balancer.js',
  './js/data/html-templates.js',
  './js/data/import-examples.js',
  './js/data/molecules.js',
  './js/data/occlusion-demos.js',
  './js/data/seed-decks.js',
  './js/services/auth.js',
  './js/services/cloud-sync.js',
  './js/services/diagnostics.js',
  './js/services/firebase-config.js',
  './js/services/realtime-relay.js',
  './js/services/theme.js',
  './js/utils/answer-matching.js',
  './js/utils/deck-tree.js',
  './js/utils/download.js',
  './js/utils/html-sanitizer.js',
  './js/utils/image.js',
  './js/utils/latex-render.js',
  './js/utils/occlusion-card-html.js',
  './js/utils/pwa.js',
  './js/utils/speech.js',
  './js/components/auth-gate.js',
  './js/components/card-editor-modal.js',
  './js/components/card-preview-modal.js',
  './js/components/deck-folder-move-modal.js',
  './js/components/deck-icon-picker-modal.js',
  './js/components/exam-date-modal.js',
  './js/components/global-search-modal.js',
  './js/components/html-sandbox-runner.js',
  './js/components/image-cropper-modal.js',
  './js/components/image-occlusion-builder.js',
  './js/components/json-deck-import-modal.js',
  './js/components/manual-card-creator-modal.js',
  './js/components/material-viewer-modal.js',
  './js/components/mind-map-cloze-player.js',
  './js/components/modal-portal.js',
  './js/components/molecule-3d-viewer.js',
  './js/components/onboarding-modal.js',
  './js/components/progress-overview.js',
  './js/components/rich-math-text.js',
  './js/components/scratchpad-drawer.js',
  './js/components/step-by-step-reveal.js',
  './js/components/sync-modal.js',
  './js/components/theme-toggle.js',
  './js/components/toast-viewport.js',
  './js/components/trash-modal.js',
  './js/components/user-menu.js',
  './js/components/workload-panel.js',
  './js/views/arena-view.js',
  './js/views/auto-generator-view.js',
  './js/views/decks-view.js',
  './js/views/guided-session-player.js',
  './js/views/html-studio-view.js',
  './js/views/login-view.js',
  './js/views/materials-view.js',
  './js/views/mental-speed-view.js',
  './js/views/onigiri-bento-view.js',
  './js/views/stats-view.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(PRECACHE_URLS.map((u) => cache.add(u))))
      .then(() => {
        // Primeira instalação sem controlador anterior ativa na hora;
        // em atualizações, aguarda confirmação do usuário (`SKIP_WAITING`) para não interromper sessão!
        if (!self.registration.active) {
          return self.skipWaiting();
        }
        return undefined;
      }),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/__farolingo_') || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(request, { cache: 'no-cache' })
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const appShell = await caches.match('./index.html');
          if (appShell) return appShell;
        }
        return new Response('Offline', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
  );
});
