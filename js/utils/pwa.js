/**
 * ============================================================================
 * FAROLINGO — Suporte a Aplicativo Instalável e Uso Offline (PWA)
 * Arquivo: js/utils/pwa.js
 * ============================================================================
 *
 * Registra o Service Worker (`sw.js`), monitora o estado de conexão (online /
 * offline) e captura o convite nativo de instalação (`beforeinstallprompt`)
 * para instalar o Farolingo no celular ou computador em 1 clique.
 */

import { registerOnAG } from '../env.js';
import { pushToast } from '../services/diagnostics.js';

const hasWindow = typeof window !== 'undefined';
let deferredInstallPrompt = null;

let pwaStatus = {
  online: hasWindow ? navigator.onLine !== false : true,
  canInstall: false,
  installed:
    hasWindow &&
    (window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator?.standalone === true),
  swReady: false,
};

const listeners = new Set();

function emit(patch) {
  pwaStatus = { ...pwaStatus, ...patch };
  listeners.forEach((fn) => fn({ ...pwaStatus }));
}

export function subscribePwaStatus(fn) {
  listeners.add(fn);
  fn({ ...pwaStatus });
  return () => listeners.delete(fn);
}

export async function promptPwaInstall() {
  if (!deferredInstallPrompt) return false;
  try {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    const accepted = choice?.outcome === 'accepted';
    emit({ canInstall: false, installed: accepted || pwaStatus.installed });
    return accepted;
  } catch {
    return false;
  }
}

export function initPwaSupport() {
  if (!hasWindow) return;

  window.addEventListener('online', () => emit({ online: true }));
  window.addEventListener('offline', () => emit({ online: false }));

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    emit({ canInstall: true });
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    emit({ canInstall: false, installed: true });
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    const host = String(location.hostname || '').toLowerCase();
    const isLocalOrPreviewHost =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '[::1]' ||
      host.endsWith('.e2b.app');

    // No binário nativo Desktop (localhost) e em previews locais, todos os módulos já estão
    // na memória local; removemos qualquer Service Worker antigo para nunca prender cache!
    if (isLocalOrPreviewHost) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      Promise.all([
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister()))),
        typeof caches !== 'undefined'
          ? caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
          : Promise.resolve(),
      ])
        .then(() => {
          emit({ swReady: false });
          if (hadController && !sessionStorage.getItem('fl_sw_local_purged_v21')) {
            sessionStorage.setItem('fl_sw_local_purged_v21', '1');
            location.reload();
          }
        })
        .catch(() => {});
      return;
    }

    let refreshingOnUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshingOnUpdate) return;
      refreshingOnUpdate = true;
      location.reload();
    });

    const promptSwUpdate = (waitingWorker) => {
      if (!waitingWorker) return;
      emit({ updateAvailable: true });
      pushToast({
        tone: 'info',
        title: 'Nova versão pronta',
        message: 'Há uma atualização do Farolingo disponível quando você terminar sua revisão.',
        actionLabel: 'Atualizar agora',
        durationMs: 0,
        dedupKey: 'pwa-sw-update',
        onAction: () => {
          try {
            waitingWorker.postMessage({ type: 'SKIP_WAITING' });
          } catch {}
        },
      });
    };

    navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          promptSwUpdate(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', () => {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              promptSwUpdate(nw);
            }
          });
        });
        reg.update().catch(() => {});
        emit({ swReady: true });
      })
      .catch(() => {});
  }
}

registerOnAG({
  initPwaSupport,
  promptPwaInstall,
  subscribePwaStatus,
});
