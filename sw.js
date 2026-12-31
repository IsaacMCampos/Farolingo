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
  './js/theme-bootstrap.js',
  './js/bootstrap-loader.js',
  './js/google-auth-bridge.js',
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
  './js/core/backup.js',
  './js/core/anki-compat.js',
  './js/core/anki-power-features.js',
  './js/core/autogenerator.js',
  './js/core/card-fields.js',
  './js/core/document-extractor.js',
  './js/core/exam-planner.js',
  './js/core/fsrs.js',
  './js/core/identity.js',
  './js/core/json-deck-importer.js',
  './js/core/master-prompt.js',
  './js/core/materials-tree.js',
  './js/core/math-text.js',
  './js/core/mental-speed-engine.js',
  './js/core/smart-hints.js',
  './js/core/state-integrity.js',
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
  './js/services/google-manual-popup.js',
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
  './js/utils/sandbox-message.js',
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

function hashPrecacheManifest(urls) {
  let hash = 2166136261;
  for (const url of urls) {
    for (let index = 0; index < url.length; index += 1) {
      hash ^= url.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// O sufixo `-atomic-v4` faz parte da versão do conjunto precacheado: ao mudar
// qualquer asset de PRECACHE_URLS, incremente-o para a web baixar o conjunto novo
// em vez de continuar servindo o cache antigo (os binários nativos rodam em
// localhost, onde o SW é removido propositalmente — ver js/utils/pwa.js).
const ACTIVE_CACHE_NAME = `${CACHE_NAME}-${hashPrecacheManifest(PRECACHE_URLS)}-atomic-v4`;
// A instalação usa um cache pendente; somente após sucesso ele se torna atual.
let currentCacheName = ACTIVE_CACHE_NAME;

const PRECACHE_PATHS = new Set(
  PRECACHE_URLS.map((url) => new URL(url, self.location.origin).pathname),
);

self.addEventListener('install', (event) => {
  const pendingCacheName = `${ACTIVE_CACHE_NAME}-pending-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(pendingCacheName);
      const additions = PRECACHE_URLS.map((url) => cache.add(url));
      try {
        // Falha na instalação se qualquer recurso essencial estiver ausente;
        // o cache pendente nunca é promovido com uma instalação parcial.
        await Promise.all(additions);
      } catch (err) {
        // Espera as escritas pendentes terminarem antes de remover o cache;
        // assim uma falha não deixa um conjunto parcial parecer válido.
        await Promise.allSettled(additions);
        await caches.delete(pendingCacheName);
        throw err;
      }
      currentCacheName = pendingCacheName;
      // Primeira instalação sem controlador anterior ativa na hora;
      // em atualizações, aguarda confirmação do usuário (`SKIP_WAITING`) para não interromper sessão!
      if (!self.registration.active) {
        await self.skipWaiting();
      }
    })(),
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
        Promise.all(
          keys
            .filter((key) => key === CACHE_NAME || key.startsWith(`${CACHE_NAME}-`))
            .filter((key) => key !== currentCacheName)
            .map((key) => caches.delete(key)),
        ),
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
    (async () => {
      const cache = await caches.open(currentCacheName);
      // O precache é lido como um conjunto versionado; a rede só preenche
      // recursos não versionados ou ausentes, nunca misturando versões antigas.
      if (PRECACHE_PATHS.has(url.pathname)) {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) return cached;
      }
      try {
        const response = await fetch(request, { cache: 'no-cache' });
        if (response && response.ok && response.type === 'basic') {
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        const cached = await cache.match(request, {
          ignoreSearch: request.mode === 'navigate',
        });
        if (cached) return cached;
        if (request.mode === 'navigate') {
          const appShell = await cache.match('./index.html');
          if (appShell) return appShell;
        }
        return new Response('Offline', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    })(),
  );
});
