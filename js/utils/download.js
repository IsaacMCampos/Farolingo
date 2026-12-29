/**
 * ============================================================================
 * FAROLINGO — Utilitários Universais de Download e Área de Transferência
 * Arquivo: js/utils/download.js
 * ============================================================================
 *
 * Garante funcionamento idêntico e confiável em:
 *   - Linux Nativo WebKit2GTK (`/__farolingo_save_download`)
 *   - Android Nativo WebView (`window.FarolingoAndroidBridge.saveBase64File`)
 *   - Windows Desktop WebView2 e Navegadores Web (Blob + revogação segura)
 *   - Clipboard universal com fallback DOM (`execCommand('copy')`) quando
 *     `navigator.clipboard` falha em contextos WebKit/WebView sem permissão.
 */

import { registerOnAG } from '../env.js';

export function getNativePlatformInfo() {
  if (typeof window === 'undefined') return { platform: 'node', webview2: false };
  if (window.__FarolingoNative && typeof window.__FarolingoNative === 'object') {
    return window.__FarolingoNative;
  }
  if (window.FarolingoAndroidBridge) {
    return { platform: 'android', webview2: false };
  }
  return { platform: 'web', webview2: false };
}

export function isPureLinuxDesktopWebKit() {
  if (typeof window === 'undefined' || typeof location === 'undefined') return false;
  if (window.__FarolingoNative?.platform === 'linux') return true;
  if (window.__FarolingoNative?.platform && window.__FarolingoNative.platform !== 'linux') {
    return false;
  }
  if (window.FarolingoAndroidBridge?.saveBase64File) return false;
  const ua = typeof navigator !== 'undefined' ? String(navigator.userAgent || '') : '';
  const port = Number(location.port || 0);
  return (
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1') &&
    port >= 45731 &&
    port <= 45799 &&
    /Linux/i.test(ua) &&
    !/Chrome|Chromium|Edg|Firefox/i.test(ua)
  );
}

export function uint8ToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Salva qualquer arquivo (`Blob`, `Uint8Array`, `ArrayBuffer` ou `string`)
 * nativamente no Android, Linux WebKit2GTK, Windows WebView2 ou Navegador Web.
 * Aceita tanto `saveFileCrossPlatform(fileName, data, mimeType)` quanto
 * `saveFileCrossPlatform({ fileName, data, mimeType })`.
 */
export async function saveFileCrossPlatform(
  fileNameOrOpts,
  dataArg,
  mimeTypeArg = 'application/octet-stream',
) {
  let fileName = fileNameOrOpts;
  let data = dataArg;
  let mimeType = mimeTypeArg;
  if (
    fileNameOrOpts &&
    typeof fileNameOrOpts === 'object' &&
    !(typeof Blob !== 'undefined' && fileNameOrOpts instanceof Blob) &&
    !(fileNameOrOpts instanceof Uint8Array)
  ) {
    fileName = fileNameOrOpts.fileName || fileNameOrOpts.name || 'farolingo-export.bin';
    data = fileNameOrOpts.data ?? fileNameOrOpts.content ?? '';
    mimeType = fileNameOrOpts.mimeType || 'application/octet-stream';
  }

  const safeName = String(fileName || 'farolingo-export.bin').trim() || 'farolingo-export.bin';
  let blob;
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    blob = data;
  } else if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
    blob = new Blob([data], { type: mimeType });
  } else {
    blob = new Blob([String(data ?? '')], { type: mimeType });
  }

  const resolvedMime = blob.type || mimeType || 'application/octet-stream';

  // 1) Ponte nativa Android (.apk)
  if (
    typeof window !== 'undefined' &&
    typeof window.FarolingoAndroidBridge?.saveBase64File === 'function'
  ) {
    const buf = await blob.arrayBuffer();
    const b64 = uint8ToBase64(new Uint8Array(buf));
    window.FarolingoAndroidBridge.saveBase64File(safeName, resolvedMime, b64);
    return { ok: true, method: 'android' };
  }

  // 2) Ponte nativa Linux WebKit2GTK (`/__farolingo_save_download`)
  if (isPureLinuxDesktopWebKit()) {
    try {
      const buf = await blob.arrayBuffer();
      const headers = { 'Content-Type': resolvedMime };
      if (typeof window !== 'undefined' && window.__FarolingoDesktopToken) {
        headers['X-Farolingo-Desktop-Token'] = String(window.__FarolingoDesktopToken);
      }
      const res = await fetch(
        `/__farolingo_save_download?name=${encodeURIComponent(safeName)}`,
        {
          method: 'POST',
          headers,
          body: buf,
        },
      );
      if (res.ok) {
        let payload = {};
        try {
          payload = await res.json();
        } catch {}
        return { ok: true, method: 'linux-native', path: payload?.path || '' };
      }
    } catch {
      // Cai no fallback padrão de navegador abaixo
    }
  }

  // 3) Navegador Web / Windows WebView2 (mantém ObjectURL vivo por 20s antes de revogar)
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = safeName;
    a.style.display = 'none';
    document.body?.appendChild(a);
    a.click();
    setTimeout(() => {
      try {
        a.remove();
      } catch {}
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }, 20_000);
    return { ok: true, method: 'browser' };
  }

  return { ok: false, method: 'unavailable' };
}

/**
 * Copia texto para a área de transferência com fallback síncrono DOM
 * para WebKit2GTK, Android WebView e contextos sem Clipboard API moderna.
 */
export async function copyTextCrossPlatform(text) {
  const str = String(text ?? '');
  if (!str) return false;

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(str);
      return true;
    } catch {
      // Tenta fallback clássico via textarea
    }
  }

  if (typeof document !== 'undefined' && document.body) {
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      ta.style.left = '-9999px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, str.length);
      const copied = Boolean(document.execCommand && document.execCommand('copy'));
      document.body.removeChild(ta);
      return copied;
    } catch {
      return false;
    }
  }

  return false;
}

registerOnAG({
  copyTextCrossPlatform,
  isPureLinuxDesktopWebKit,
  saveFileCrossPlatform,
  uint8ToBase64,
});
