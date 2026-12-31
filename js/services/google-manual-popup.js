/**
 * ============================================================================
 * FAROLINGO — Login Google alternativo (sem depender do gapi)
 * Arquivo: js/services/google-manual-popup.js
 * ============================================================================
 *
 * O `signInWithPopup` do SDK do Firebase depende de três elos frágeis em
 * navegadores com bloqueadores de script, VPN ou proteção anti-tracking:
 *   1) carregar https://apis.google.com/js/api.js (gapi);
 *   2) criar um iframe cross-origin via `gapi.iframes`;
 *   3) acessar o armazenamento desse iframe.
 * Se o elo 1 cai (script bloqueado), o SDK rejeita com
 * `auth/internal-error` ANTES de abrir a janela do Google.
 *
 * Este fluxo reproduz o protocolo do handler do Firebase sem gapi:
 *   1) cria o iframe-relé (`/__/auth/iframe`, mesma URL que o SDK monta)
 *      com um `<iframe>` comum — é ele que o handler encontra no opener;
 *   2) abre `__/auth/handler` em popup com os mesmos parâmetros do SDK;
 *   3) escuta o `postMessage` do popup/relé (origem do authDomain) e
 *      extrai o `authEvent` ({ postBody, urlResponse, sessionId });
 *   4) troca o token via REST `accounts:signInWithIdp` (mesmo corpo do SDK);
 *   5) restaura o usuário no SDK (`restoreUserFromJSON`) para a sessão
 *      completa (persistência, refresh de token etc.).
 *
 * Popup e iframe-relé são criados SINCRONAMENTE no início (ainda dentro do
 * gesto do usuário que chamou a função), para nenhum bloqueador de popup
 * interferir depois de um `await`.
 */

const SDK_VERSION = '13.4.0';
const MANUAL_TIMEOUT_MS = 180000;

function makeError(code, friendlyMessage) {
  const err = new Error(friendlyMessage);
  err.code = code;
  err.friendlyMessage = friendlyMessage;
  return err;
}

/**
 * Procura um `authEvent` (ou um erro dele) dentro de payloads de postMessage
 * em qualquer formato conhecido: objeto direto, `{ authEvent: {...} }`,
 * RPC do relé (`{ method, args: [...] }`), arrays aninhados ou JSON em texto.
 */
export function extractAuthEventFromPayload(data, depth = 0) {
  if (depth > 8 || data === null || data === undefined) return null;
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return extractAuthEventFromPayload(JSON.parse(trimmed), depth + 1);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      const hit = extractAuthEventFromPayload(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof data === 'object') {
    if (typeof data.postBody === 'string' && data.postBody.length > 0) {
      return { authEvent: data };
    }
    const nestedError =
      data.error && typeof data.error === 'object' && typeof data.error.code === 'string'
        ? data.error
        : null;
    if (nestedError && nestedError.code) {
      return { error: nestedError };
    }
    for (const value of Object.values(data)) {
      const hit = extractAuthEventFromPayload(value, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

function randomEventId() {
  let id = '';
  for (let i = 0; i < 10; i += 1) id += String(Math.floor(Math.random() * 10));
  return id;
}

export function waitForAuthEvent({ popup = null, handlerOrigin, timeoutMs = MANUAL_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      clearInterval(pollTimer);
      clearTimeout(timeoutTimer);
      fn(value);
    };
    const onMessage = (event) => {
      if (event.origin !== handlerOrigin) return;
      const hit = extractAuthEventFromPayload(event.data);
      if (!hit) return;
      if (hit.authEvent) {
        finish(resolve, hit.authEvent);
      } else if (hit.error) {
        finish(
          reject,
          makeError(
            hit.error.code || 'auth/internal-error',
            `O Google devolveu um erro (${hit.error.code || 'erro desconhecido'}). Tente novamente.`,
          ),
        );
      }
    };
    const pollTimer = popup
      ? setInterval(() => {
          if (popup.closed) {
            finish(
              reject,
              makeError(
                'auth/popup-closed-by-user',
                'A janela do Google foi fechada antes de concluir.',
              ),
            );
          }
        }, 500)
      : null;
    const timeoutTimer = setTimeout(() => {
      finish(
        reject,
        makeError(
          'auth/login-timeout',
          'O login com Google demorou demais para responder. Tente novamente.',
        ),
      );
    }, timeoutMs);
    window.addEventListener('message', onMessage);
  });
}

async function exchangeIdpToken({ firebaseConfig, authEvent }) {
  const body = {
    requestUri: authEvent.urlResponse || authEvent.requestUri || '',
    sessionId: authEvent.sessionId || '',
    postBody: authEvent.postBody,
    returnSecureToken: true,
    returnIdpCredential: true,
  };
  if (authEvent.tenantId) body.tenantId = authEvent.tenantId;

  let res;
  try {
    res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=${firebaseConfig.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Firebase-Locale': 'pt-BR' },
        body: JSON.stringify(body),
      },
    );
  } catch {
    throw makeError(
      'auth/network-request-failed',
      'Sem conexão com o Firebase para concluir o login Google. Verifique sua internet e tente novamente.',
    );
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.idToken || !json?.localId) {
    const detail = json?.error?.message || `HTTP ${res.status}`;
    throw makeError(
      'auth/idp-exchange-failed',
      `A troca do token do Google falhou (${detail}). Tente novamente.`,
    );
  }
  return json;
}

function buildUserJson(idp) {
  const now = Date.now();
  const providerInfo = Array.isArray(idp.providerUserInfo)
    ? idp.providerUserInfo.find((p) => p?.providerId === 'google.com')
    : null;
  return {
    uid: idp.localId,
    email: idp.email || '',
    displayName: idp.displayName || '',
    emailVerified: Boolean(idp.emailVerified),
    isAnonymous: false,
    photoURL: idp.photoUrl || '',
    providerData: [
      {
        providerId: 'google.com',
        uid: providerInfo?.federatedId || idp.localId,
        displayName: idp.displayName || '',
        email: idp.email || '',
        photoURL: idp.photoUrl || '',
      },
    ],
    stsTokenManager: {
      refreshToken: idp.refreshToken || '',
      accessToken: idp.idToken,
      expirationTime: now + Number(idp.expiresIn || 3600) * 1000,
    },
    createdAt: String(now),
    lastLoginAt: String(now),
  };
}

/**
 * Cria o iframe-relé do authDomain (mesma URL que o SDK monta para o
 * gapi.iframes criar) com um `<iframe>` comum. É ele que o handler em
 * popup/redirect encontra no opener e usa para guardar/devolver o evento.
 */
export function mountRelayIframe(firebaseConfig) {
  const relayFrame = document.createElement('iframe');
  relayFrame.src = `https://${firebaseConfig.authDomain}/__/auth/iframe?apiKey=${encodeURIComponent(firebaseConfig.apiKey)}&appName=${encodeURIComponent('[DEFAULT]')}&v=${SDK_VERSION}`;
  relayFrame.style.cssText =
    'position:absolute;top:-100px;width:1px;height:1px;visibility:hidden';
  relayFrame.setAttribute('aria-hidden', 'true');
  relayFrame.setAttribute('tabindex', '-1');
  document.body.appendChild(relayFrame);
  return relayFrame;
}

/**
 * Monta a URL do handler para o fluxo por REDIRECIONAMENTO (sem popup):
 * a própria janela navega até o Google e volta para `redirectUrl` com o
 * evento guardado no authDomain — consumido pelo iframe-relé na volta.
 * Mesmos parâmetros que o SDK usa no signInWithRedirect.
 */
export function startGoogleRedirect({ firebaseConfig, redirectUrl }) {
  const handlerParams = new URLSearchParams({
    apiKey: firebaseConfig.apiKey,
    appName: '[DEFAULT]',
    authType: 'signInViaRedirect',
    redirectUrl,
    v: SDK_VERSION,
    eventId: randomEventId(),
    providerId: 'google.com',
    customParameters: JSON.stringify({ prompt: 'select_account' }),
    scopes: 'profile',
  });
  return `https://${firebaseConfig.authDomain}/__/auth/handler?${handlerParams.toString()}`;
}

/** Troca o authEvent por uma sessão completa do Firebase (REST + restore). */
export async function completeAuthEventForUser({ sdk, auth, firebaseConfig, authEvent }) {
  const idp = await exchangeIdpToken({ firebaseConfig, authEvent });
  const userJson = buildUserJson(idp);
  let user = null;
  try {
    const cred = await sdk.restoreUserFromJSON(auth, userJson);
    user = cred?.user || null;
  } catch {}
  if (!user) {
    user = {
      uid: userJson.uid,
      email: userJson.email,
      displayName: userJson.displayName,
      providerData: userJson.providerData,
      toJSON: () => userJson,
    };
  }
  return { user, userJson };
}

/**
 * Abre o seletor de contas do Google sem gapi e devolve um usuário do SDK
 * (restaurado via restoreUserFromJSON) ou um objeto equivalente com toJSON.
 */
export async function signInWithGoogleManualPopup({ sdk, auth, firebaseConfig }) {
  const authDomain = firebaseConfig.authDomain;
  const handlerOrigin = `https://${authDomain}`;
  const eventId = randomEventId();

  // 1) Iframe-relé: mesma URL que o SDK monta para o gapi.iframes criar.
  const relayFrame = mountRelayIframe(firebaseConfig);

  // 2) Popup do handler: mesmos parâmetros que o SDK usa no signInWithPopup.
  const handlerParams = new URLSearchParams({
    apiKey: firebaseConfig.apiKey,
    appName: '[DEFAULT]',
    authType: 'signInWithPopup',
    redirectUrl: window.location.href,
    v: SDK_VERSION,
    eventId,
    providerId: 'google.com',
    customParameters: JSON.stringify({ prompt: 'select_account' }),
    scopes: 'profile',
  });
  const popup = window.open(
    `${handlerOrigin}/__/auth/handler?${handlerParams.toString()}`,
    'farolingo-google-auth',
    'popup=yes,width=500,height=620',
  );
  if (!popup) {
    relayFrame.remove();
    throw makeError(
      'auth/popup-blocked',
      'O navegador bloqueou a janela do Google. Permita pop-ups para este endereço e tente novamente.',
    );
  }

  try {
    const authEvent = await waitForAuthEvent({ popup, handlerOrigin });
    return await completeAuthEventForUser({ sdk, auth, firebaseConfig, authEvent });
  } finally {
    try {
      popup.close();
    } catch {}
    relayFrame.remove();
  }
}
