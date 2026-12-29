/**
 * ============================================================================
 * FAROLINGO — Sistema Global de Toasts Acessíveis (aria-live) & Diagnóstico Local
 * Arquivo: js/services/diagnostics.js
 * ============================================================================
 *
 * Resolve dois pilares fundamentais de confiabilidade e suporte:
 *   1) Feedback visível e acessível (`role="status"` / `aria-live="polite"`)
 *      com duração confortável (≥ 6,5 s), botão Fechar e ação contextual
 *      (ex.: "Desfazer" por 9 s após responder um cartão).
 *   2) Registro circular local redigido (`MAX_DIAG_ENTRIES = 80`) de erros de
 *      rede, armazenamento, sincronização ou limites, sem gravar o conteúdo
 *      privado dos cartões do aluno — exportável em 1 clique para suporte.
 */

import { registerOnAG } from '../env.js';

const DIAG_STORAGE_KEY = 'farolingo_diagnostics_log_v1';
const MAX_DIAG_ENTRIES = 80;

let toastSeq = 1;
let activeToasts = [];
const toastListeners = new Set();
const toastTimers = new Map();

function emitToasts() {
  const snapshot = [...activeToasts];
  for (const fn of toastListeners) {
    try {
      fn(snapshot);
    } catch {}
  }
}

/**
 * Exibe uma notificação acessível na fila global de Toasts.
 * @param {object|string} input
 * @returns {number} id do toast
 */
export function pushToast(input) {
  const opts = typeof input === 'string' ? { message: input } : input || {};
  const title = String(opts.title || '').trim();
  const message = String(opts.message || title || '').trim();
  if (!message) return 0;

  const tone = opts.tone || opts.kind || 'info'; // 'info' | 'success' | 'warning' | 'error'
  const durationMs =
    typeof opts.durationMs === 'number'
      ? opts.durationMs
      : opts.onAction
        ? 9000
        : tone === 'error' || tone === 'warning'
          ? 8500
          : 6500;

  const dedupKey = opts.dedupKey || `${tone}:${title}:${message}`;
  const existing = activeToasts.find((t) => t.dedupKey === dedupKey);
  if (existing) {
    const prevTimer = toastTimers.get(existing.id);
    if (prevTimer) clearTimeout(prevTimer);
    existing.createdAtMs = Date.now();
    existing.title = title || existing.title;
    existing.actionLabel = opts.actionLabel || existing.actionLabel;
    existing.onAction = opts.onAction || existing.onAction;
    if (durationMs > 0) {
      const t = setTimeout(() => dismissToast(existing.id), durationMs);
      if (typeof t?.unref === 'function') t.unref();
      toastTimers.set(existing.id, t);
    }
    emitToasts();
    return existing.id;
  }

  const id = toastSeq++;
  const item = {
    id,
    dedupKey,
    title: title && title !== message ? title : '',
    message,
    tone,
    actionLabel: opts.actionLabel || '',
    onAction: typeof opts.onAction === 'function' ? opts.onAction : null,
    createdAtMs: Date.now(),
  };

  activeToasts = [...activeToasts.slice(-3), item];
  if (durationMs > 0) {
    const t = setTimeout(() => dismissToast(id), durationMs);
    if (typeof t?.unref === 'function') t.unref();
    toastTimers.set(id, t);
  }
  emitToasts();
  return id;
}

export function dismissToast(id) {
  const timer = toastTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    toastTimers.delete(id);
  }
  const next = activeToasts.filter((t) => t.id !== id);
  if (next.length !== activeToasts.length) {
    activeToasts = next;
    emitToasts();
  }
}

export function subscribeToasts(listener) {
  toastListeners.add(listener);
  try {
    listener([...activeToasts]);
  } catch {}
  return () => toastListeners.delete(listener);
}

/** Redige e-mails, tokens longos e data URIs antes de gravar no log técnico. */
export function redactSensitiveText(raw = '') {
  return String(raw ?? '')
    .replace(/data:[^;\s]+;base64,[A-Za-z0-9+/=%]+/g, '[data-uri-redacted]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email-redacted]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[token-redacted]')
    .slice(0, 320);
}

let inMemoryDiagLog = null;

function loadDiagEntries() {
  if (Array.isArray(inMemoryDiagLog)) return inMemoryDiagLog;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(DIAG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          inMemoryDiagLog = parsed.slice(-MAX_DIAG_ENTRIES);
          return inMemoryDiagLog;
        }
      }
    }
  } catch {}
  inMemoryDiagLog = [];
  return inMemoryDiagLog;
}

export function recordDiagnosticEvent(category = 'app', message = '', detail = '') {
  const list = loadDiagEntries();
  const entry = {
    ts: new Date().toISOString(),
    category: String(category || 'app').slice(0, 32),
    message: redactSensitiveText(message),
    detail: detail ? redactSensitiveText(detail) : undefined,
  };
  list.push(entry);
  if (list.length > MAX_DIAG_ENTRIES) {
    list.splice(0, list.length - MAX_DIAG_ENTRIES);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DIAG_STORAGE_KEY, JSON.stringify(list));
    }
  } catch {}
  return entry;
}

export function getDiagnosticEntries() {
  return [...loadDiagEntries()];
}

export function clearDiagnosticEntries() {
  inMemoryDiagLog = [];
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(DIAG_STORAGE_KEY);
    }
  } catch {}
}

export async function buildDiagnosticsReport(extraSummary = {}) {
  let storageQuota = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      storageQuota = {
        usageBytes: Number(est.usage || 0),
        quotaBytes: Number(est.quota || 0),
        usagePct: est.quota ? Number(((est.usage / est.quota) * 100).toFixed(2)) : 0,
      };
    }
  } catch {}

  const nativeInfo =
    typeof window !== 'undefined' && window.__FarolingoNative
      ? window.__FarolingoNative
      : {
          platform:
            typeof window !== 'undefined' && window.FarolingoAndroidBridge
              ? 'android'
              : 'web',
        };

  return {
    app: 'Farolingo',
    version: '2.1.0',
    generatedAt: new Date().toISOString(),
    native: nativeInfo,
    online: typeof navigator !== 'undefined' ? Boolean(navigator.onLine) : true,
    userAgent:
      typeof navigator !== 'undefined' ? redactSensitiveText(navigator.userAgent || '') : 'node',
    storageQuota,
    summary: extraSummary,
    recentEvents: getDiagnosticEntries().slice(-50),
  };
}

export const recordDiagnostic = recordDiagnosticEvent;

registerOnAG({
  buildDiagnosticsReport,
  clearDiagnosticEntries,
  dismissToast,
  getDiagnosticEntries,
  pushToast,
  recordDiagnostic,
  recordDiagnosticEvent,
  redactSensitiveText,
  subscribeToasts,
});
