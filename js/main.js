/**
 * ============================================================================
 * FAROLINGO — Ponto de Entrada Principal (ES Modules Nativos)
 * Arquivo: js/main.js
 * ============================================================================
 *
 * Inicializa em ordem explícita:
 *   1) Serviço de temas e compatibilidade visual Anki / Onigiri
 *   2) Suporte offline, PWA e ponte nativa para download em Android WebView
 *   3) Banco local (IndexedDB) e todas as rotas internas (`/api/*`)
 *   4) Interface principal com autenticação (`AuthGate`)
 */

import { ReactDOM, jsx } from './env.js';
import './services/theme.js';
import { initPwaSupport } from './utils/pwa.js';
import { isPureLinuxDesktopWebKit, saveFileCrossPlatform } from './utils/download.js';
import { setupLocalApi } from './api/router.js';
import './api/routes/index.js';
import { AuthGate } from './components/auth-gate.js';

/**
 * Em WebView Android (.apk) ou WebKit2GTK puro no Linux, links `<a href="blob:..." download="...">`
 * não disparam o gerenciador de downloads sozinhos, e chamadas imediatas a `URL.revokeObjectURL(url)`
 * podiam invalidar o blob antes da leitura assíncrona. Esta ponte retém o Blob temporariamente
 * e entrega o arquivo nativamente para Android (`saveBase64File`) ou Linux (`/__farolingo_save_download`).
 */
function setupAndroidDownloadBridge() {
  if (typeof window === 'undefined' || typeof HTMLAnchorElement === 'undefined') {
    return;
  }
  const hasAndroidBridge = Boolean(window.FarolingoAndroidBridge?.saveBase64File);
  const isPureLinuxWebKit = isPureLinuxDesktopWebKit();

  if (!hasAndroidBridge && !isPureLinuxWebKit) {
    return;
  }

  const recentBlobByUrl = new Map();
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const nativeCreateObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function patchedCreateObjectURL(obj) {
      const url = nativeCreateObjectURL(obj);
      if (typeof Blob !== 'undefined' && obj instanceof Blob) {
        recentBlobByUrl.set(url, obj);
        setTimeout(() => recentBlobByUrl.delete(url), 30_000);
      }
      return url;
    };
  }

  const nativeClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function patchedAnchorClick(...args) {
    const href = String(this.href || '');
    const downloadName = this.getAttribute('download');
    if (downloadName && (href.startsWith('blob:') || href.startsWith('data:'))) {
      const cachedBlob = recentBlobByUrl.get(href);
      const blobPromise = cachedBlob
        ? Promise.resolve(cachedBlob)
        : fetch(href).then((r) => r.blob());

      blobPromise
        .then(async (blob) => {
          const res = await saveFileCrossPlatform(
            downloadName,
            blob,
            blob.type || 'application/octet-stream',
          );
          if (!res.ok) {
            nativeClick.apply(this, args);
          }
        })
        .catch(() => nativeClick.apply(this, args));
      return;
    }
    return nativeClick.apply(this, args);
  };
}

/**
 * Quando aberto pelo executável Desktop (`localhost:45731..45799`),
 * mantém um sinal leve de presença para que o servidor local permaneça ativo
 * enquanto a aba estiver aberta no navegador padrão (Firefox, Chrome, etc.) e
 * encerre sozinho alguns segundos após fechar a última aba.
 */
function setupDesktopServerLifecycle() {
  if (typeof window === 'undefined' || typeof location === 'undefined') return;
  const isLocalDesktopPort =
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1') &&
    Number(location.port) >= 45731 &&
    Number(location.port) <= 45799;
  if (!isLocalDesktopPort) return;

  const tabId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const sendPing = () => {
    fetch(`/__farolingo_heartbeat?tab=${tabId}`, { method: 'POST', keepalive: true }).catch(
      () => {},
    );
  };

  sendPing();
  const timer = setInterval(sendPing, 10_000);

  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    if (navigator.sendBeacon) {
      navigator.sendBeacon(`/__farolingo_bye?tab=${tabId}`);
    } else {
      fetch(`/__farolingo_bye?tab=${tabId}`, { method: 'POST', keepalive: true }).catch(() => {});
    }
  });
}

initPwaSupport();
setupAndroidDownloadBridge();
setupDesktopServerLifecycle();
setupLocalApi();

const rootElement = document.getElementById('root');
if (rootElement && ReactDOM?.createRoot) {
  ReactDOM.createRoot(rootElement).render(jsx`<${AuthGate} />`);
}
