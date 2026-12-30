import { registerOnAG } from '../env.js';
import { jsonResponse, loadStateAsync, saveStateAsync } from './storage.js';
import { validateStateIntegrity } from '../core/state-integrity.js';

/** Rotas registradas pelos arquivos em js/api/routes, avaliadas na ordem de registro. */
const routes = [];

function generateSessionApiToken() {
  try {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      return Array.from(b)
        .map((x) => x.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {}
  return `tok-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SESSION_API_TOKEN = generateSessionApiToken();

function getSessionApiToken() {
  return SESSION_API_TOKEN;
}

function addRoute(match, handle) {
  routes.push({ match, handle });
}

function resolveBaseOrigin() {
  if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
    return window.location.origin;
  }
  return 'http://localhost';
}

async function normalizeFetchInput(input, init = {}) {
  if (typeof input === 'string') {
    return { rawUrl: input, options: init };
  }
  if (typeof URL !== 'undefined' && input instanceof URL) {
    return { rawUrl: input.href, options: init };
  }
  if (typeof Request !== 'undefined' && input instanceof Request) {
    let bodyText = init.body;
    if (bodyText === undefined && input.method !== 'GET' && input.method !== 'HEAD') {
      try {
        bodyText = await input.clone().text();
      } catch {
        bodyText = '';
      }
    }
    const mergedHeaders = new Headers(input.headers || {});
    if (init.headers) {
      const extra = new Headers(init.headers);
      extra.forEach((v, k) => mergedHeaders.set(k, v));
    }
    return {
      rawUrl: input.url,
      options: {
        ...init,
        method: init.method || input.method || 'GET',
        headers: mergedHeaders,
        body: bodyText,
      },
    };
  }
  return { rawUrl: String(input?.url || ''), options: init };
}

function extractHeaderValue(headers, name) {
  if (!headers) return '';
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    return headers.get(name) || '';
  }
  if (Array.isArray(headers)) {
    const found = headers.find(([k]) => String(k).toLowerCase() === name.toLowerCase());
    return found ? String(found[1] || '') : '';
  }
  if (typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === name.toLowerCase()) return String(v ?? '');
    }
  }
  return '';
}

async function handleApiRequest(urlObj, options = {}) {
  if (options?.signal?.aborted) {
    const abortErr = new Error('The operation was aborted.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  // Toda operação local exige o token efêmero. O fetch do aplicativo o injeta
  // automaticamente; requisições sem ele não podem mutar o estado.
  const providedToken = extractHeaderValue(options.headers, 'X-Farolingo-Api-Token');
  if (providedToken !== SESSION_API_TOKEN) {
    return jsonResponse({ error: 'Token de sessão ausente ou inválido.' }, 403);
  }

  const method = String(options.method || 'GET').toUpperCase();
  const preContext = {
    url: urlObj,
    options,
    pathname: urlObj.pathname,
    method,
    nowMs: Date.now(),
  };

  // Verifica existência da rota ANTES de parsear body ou carregar estado do IndexedDB!
  const route = routes.find((r) => r.match(preContext));
  if (!route) {
    return jsonResponse({ error: 'Rota não encontrada.' }, 404);
  }

  let parsedBody = {};
  if (options.body !== undefined && options.body !== null && options.body !== '') {
    if (typeof options.body === 'string') {
      try {
        parsedBody = JSON.parse(options.body);
      } catch {
        return jsonResponse(
          { error: 'Formato JSON inválido no corpo da requisição.' },
          400,
        );
      }
    } else if (typeof options.body === 'object') {
      parsedBody = options.body;
    }
  }

  const context = {
    ...preContext,
    body: parsedBody && typeof parsedBody === 'object' ? parsedBody : {},
    state: await loadStateAsync(),
  };

  const snapshotBeforeRoute = (() => {
    try {
      return structuredClone(context.state);
    } catch {
      return JSON.parse(JSON.stringify(context.state));
    }
  })();
  const rollbackRoute = async () => {
    try {
      await saveStateAsync(snapshotBeforeRoute, {
        fromRemoteSync: true,
        skipIntegrityCheck: true,
      });
    } catch {}
  };

  try {
    const response = await route.handle(context);
    const integrityErrors = validateStateIntegrity(context.state);
    if (integrityErrors.length > 0) {
      await rollbackRoute();
      return jsonResponse(
        { error: `Integridade referencial inválida: ${integrityErrors[0]}`, details: integrityErrors },
        400,
      );
    }
    if (response?.status >= 400) await rollbackRoute();
    return response;
  } catch (err) {
    await rollbackRoute();
    if (err?.code === 'STATE_INTEGRITY_ERROR' || err?.name === 'RangeError') {
      return jsonResponse(
        { error: err.message, details: err.details || [] },
        400,
      );
    }
    return jsonResponse(
      { error: err?.message || 'Erro interno ao processar operação local.' },
      500,
    );
  }
}

/** Faz com que fetch('/api/...') (string, URL ou Request) seja atendido localmente com segurança. */
function setupLocalApi() {
  const originalFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const { rawUrl, options } = await normalizeFetchInput(input, init);
    if (!rawUrl) return originalFetch(input, init);

    const baseOrigin = resolveBaseOrigin();
    let parsedUrl = null;
    try {
      parsedUrl = new URL(rawUrl, baseOrigin);
    } catch {
      return originalFetch(input, init);
    }

    const isSameLocalOrigin =
      rawUrl.startsWith('/api/') ||
      (parsedUrl.origin === baseOrigin && parsedUrl.pathname.startsWith('/api/'));

    if (!isSameLocalOrigin) {
      return originalFetch(input, init);
    }

    const headers = new Headers(options?.headers || {});
    if (!headers.has('X-Farolingo-Api-Token')) {
      headers.set('X-Farolingo-Api-Token', SESSION_API_TOKEN);
    }
    return handleApiRequest(parsedUrl, { ...options, headers });
  };
}

/** Helper padronizado de fetch interno que anexa automaticamente o token efêmero de sessão. */
async function apiFetch(path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('X-Farolingo-Api-Token', SESSION_API_TOKEN);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return window.fetch(path, { ...init, headers });
}

registerOnAG({ addRoute, apiFetch, getSessionApiToken, setupLocalApi });
export { addRoute, apiFetch, getSessionApiToken, setupLocalApi };
