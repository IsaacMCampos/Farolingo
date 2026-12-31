/**
 * ============================================================================
 * FAROLINGO — Autenticação Unificada (1 Conta Única por E-mail + Google no APK)
 * Arquivo: js/services/auth.js
 * ============================================================================
 *
 * Regras garantidas por este módulo:
 *   1) Login com Google disponível tanto no Desktop quanto no APK Android.
 *   2) Proibição estrita de duas contas com o mesmo e-mail: todo e-mail é
 *      normalizado (`trim().toLowerCase()`) e bloqueado contra novo cadastro
 *      duplicado caso já exista conta Google ou E-mail/Senha para aquele endereço.
 *   3) Sessão persistente na máquina/navegador (só sai ao clicar em "Sair").
 *   4) Suporte oficial a encerramento/exclusão definitiva de credencial no
 *      servidor Firebase (`accounts:delete`) e unificação/restauração local.
 */

import { registerOnAG } from '../env.js';
import { generateStableId } from '../core/identity.js';
import {
  normalizeAccountEmail,
  unifyAndRestoreAccountStorage,
  wipeAllLocalAccountsStorage,
} from '../api/storage.js';
import { pushToast, recordDiagnostic } from './diagnostics.js';
import { firebaseConfig } from './firebase-config.js';
import { signInWithGoogleManualPopup } from './google-manual-popup.js';

const SAVED_AUTH_KEY = 'farolingo_persisted_user_v1';
const LOCAL_GUEST_KEY = 'farolingo_local_device_user_v1';
const KNOWN_EMAILS_KEY = 'farolingo_known_emails_v1';

const LOCAL_USER_OBJ = {
  uid: 'local-device',
  email: '',
  displayName: 'Modo local neste aparelho',
  isLocal: true,
  isLocalOnly: true,
};

function generateCryptographicOAuthSid() {
  return generateStableId('sid');
}

function isDesktopLocalhost() {
  if (typeof window !== 'undefined' && window.FarolingoAndroidBridge) return true;
  if (typeof location === 'undefined') return false;
  const port = Number(location.port);
  return (
    (location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1' ||
      location.hostname === '[::1]') &&
    port >= 45731 &&
    port <= 45799
  );
}

function readKnownEmails() {
  try {
    const raw = localStorage.getItem(KNOWN_EMAILS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveKnownEmails(map) {
  try {
    localStorage.setItem(KNOWN_EMAILS_KEY, JSON.stringify(map || {}));
  } catch {}
  if (isDesktopLocalhost()) {
    fetch('/__farolingo_machine_userdata?uid=known_emails_registry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(map || {}),
    }).catch(() => {});
  }
}

function detectProviderId(fbUser) {
  const providers = Array.isArray(fbUser?.providerData)
    ? fbUser.providerData.map((p) => p?.providerId).filter(Boolean)
    : [];
  if (providers.includes('google.com')) return 'google.com';
  if (providers.includes('password')) return 'password';
  return providers[0] || 'password';
}

function recordKnownEmailLogin(fbUser) {
  const norm = normalizeAccountEmail(fbUser?.email || '');
  if (!norm || !fbUser?.uid) return null;

  const registry = readKnownEmails();
  const prev = registry[norm] || { email: norm, uids: [], providers: [] };
  const provider = detectProviderId(fbUser);

  if (!prev.uids.includes(fbUser.uid)) prev.uids.push(fbUser.uid);
  if (!prev.providers.includes(provider)) prev.providers.push(provider);
  if (provider === 'google.com') {
    prev.primaryUid = fbUser.uid;
    prev.primaryProvider = 'google.com';
  } else if (!prev.primaryUid) {
    prev.primaryUid = fbUser.uid;
    prev.primaryProvider = provider;
  }
  prev.updatedAt = Date.now();
  registry[norm] = prev;
  saveKnownEmails(registry);
  return prev;
}

function removeEmailOrUidFromRegistry(normEmail, uidToRemove) {
  const registry = readKnownEmails();
  if (normEmail && registry[normEmail]) {
    if (uidToRemove) {
      registry[normEmail].uids = (registry[normEmail].uids || []).filter((u) => u !== uidToRemove);
      if (registry[normEmail].uids.length === 0) {
        delete registry[normEmail];
      }
    } else {
      delete registry[normEmail];
    }
    saveKnownEmails(registry);
  }
}

function readSavedUserFromStorage() {
  try {
    const raw = localStorage.getItem(SAVED_AUTH_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.uid === 'string' && parsed.uid.length > 0) {
      return {
        uid: parsed.uid,
        email: normalizeAccountEmail(parsed.email || ''),
        displayName: parsed.displayName || '',
        providerId: parsed.providerId || '',
        isCachedSession: true,
      };
    }
  } catch {}
  return null;
}

function writeSavedUserToStorage(userObj) {
  try {
    if (!userObj || !userObj.uid || userObj.isLocalOnly) return;
    const payload = {
      uid: userObj.uid,
      email: normalizeAccountEmail(userObj.email || ''),
      displayName: userObj.displayName || '',
      providerId: detectProviderId(userObj),
      savedAt: Date.now(),
    };
    localStorage.setItem(SAVED_AUTH_KEY, JSON.stringify(payload));
    if (isDesktopLocalhost()) {
      fetch('/__farolingo_machine_auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).catch(() => {});
    }
  } catch {}
}

function clearSavedUserEverywhere() {
  try {
    localStorage.removeItem(SAVED_AUTH_KEY);
    localStorage.removeItem(LOCAL_GUEST_KEY);
  } catch {}
  if (isDesktopLocalhost()) {
    fetch('/__farolingo_machine_auth', { method: 'DELETE' }).catch(() => {});
  }
}

function getLocalGuestEnabled() {
  try {
    return localStorage.getItem(LOCAL_GUEST_KEY) === '1';
  } catch {
    return false;
  }
}

function setLocalGuestEnabled(enabled) {
  try {
    if (enabled) localStorage.setItem(LOCAL_GUEST_KEY, '1');
    else localStorage.removeItem(LOCAL_GUEST_KEY);
  } catch {}
  if (isDesktopLocalhost()) {
    const payload = enabled ? LOCAL_USER_OBJ : null;
    fetch('/__farolingo_machine_auth', {
      method: payload ? 'POST' : 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: payload ? JSON.stringify(payload) : undefined,
    }).catch(() => {});
  }
}

const sdk = typeof window !== 'undefined' ? window.FirebaseSDK : null;
const app = sdk ? sdk.initializeApp(firebaseConfig) : null;
const auth = sdk && app ? sdk.getAuth(app) : { currentUser: null, languageCode: 'pt-BR' };
auth.languageCode = 'pt-BR';

if (sdk && app && typeof location !== 'undefined' && location.protocol.startsWith('http')) {
  sdk
    .isSupported()
    .then((supported) => supported && sdk.getAnalytics(app))
    .catch(() => {});
}

const listeners = new Set();
let liveFirebaseUser = undefined;
let cachedUser = readSavedUserFromStorage();
let machineAuthChecked = !isDesktopLocalhost() || Boolean(cachedUser) || getLocalGuestEnabled();

// Sincroniza registro de e-mails conhecidos salvo na máquina Windows (.exe)
if (isDesktopLocalhost()) {
  fetch('/__farolingo_machine_userdata?uid=known_emails_registry')
    .then((r) => (r.ok ? r.json() : null))
    .then((diskMap) => {
      if (diskMap && typeof diskMap === 'object' && !Array.isArray(diskMap)) {
        const merged = { ...diskMap, ...readKnownEmails() };
        try {
          localStorage.setItem(KNOWN_EMAILS_KEY, JSON.stringify(merged));
        } catch {}
      }
    })
    .catch(() => {});
}

if (!machineAuthChecked) {
  fetch('/__farolingo_machine_auth')
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && data.uid) {
        if (data.isLocalOnly || data.uid === 'local-device') {
          try {
            localStorage.setItem(LOCAL_GUEST_KEY, '1');
          } catch {}
        } else {
          cachedUser = {
            uid: data.uid,
            email: normalizeAccountEmail(data.email || ''),
            displayName: data.displayName || '',
            providerId: data.providerId || '',
            isCachedSession: true,
          };
          try {
            localStorage.setItem(SAVED_AUTH_KEY, JSON.stringify(cachedUser));
          } catch {}
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      machineAuthChecked = true;
      notifyListeners();
    });
}

function resolveEffectiveUser() {
  if (auth.currentUser) return auth.currentUser;
  if (liveFirebaseUser) return liveFirebaseUser;
  if (cachedUser) return cachedUser;
  if (getLocalGuestEnabled()) return LOCAL_USER_OBJ;
  if (!machineAuthChecked || liveFirebaseUser === undefined) return undefined;
  return null;
}

function notifyListeners() {
  const effective = resolveEffectiveUser();
  if (effective === undefined) return;
  for (const cb of listeners) {
    try {
      cb(effective);
    } catch {}
  }
}

/**
 * Se o usuário entrou numa credencial E-mail/Senha duplicada quando já existe
 * conta Google registrada para o MESMO e-mail neste aparelho, migra os dados
 * para o e-mail unificado e remove automaticamente o login duplicado no Firebase.
 */
async function autoEliminateDuplicatePasswordCredentialIfNeeded(fbUser) {
  try {
    const norm = normalizeAccountEmail(fbUser?.email || '');
    if (!norm) return false;
    const provider = detectProviderId(fbUser);
    const registry = readKnownEmails();
    const entry = registry[norm];
    if (
      provider === 'password' &&
      entry &&
      Array.isArray(entry.providers) &&
      entry.providers.includes('google.com') &&
      entry.primaryUid &&
      entry.primaryUid !== fbUser.uid &&
      typeof fbUser.getIdToken === 'function'
    ) {
      await unifyAndRestoreAccountStorage(fbUser.uid, norm);
      const idToken = await fbUser.getIdToken(true);
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${firebaseConfig.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        },
      );
      if (res.ok) {
        removeEmailOrUidFromRegistry(norm, fbUser.uid);
      }
    }
  } catch {}
  return false;
}

if (sdk && app) {
  sdk.onAuthStateChanged(auth, async (fbUser) => {
    liveFirebaseUser = fbUser || null;
    if (fbUser) {
      setLocalGuestEnabled(false);
      recordKnownEmailLogin(fbUser);
      cachedUser = {
        uid: fbUser.uid,
        email: normalizeAccountEmail(fbUser.email || ''),
        displayName: fbUser.displayName || '',
        providerId: detectProviderId(fbUser),
        isCachedSession: true,
      };
      writeSavedUserToStorage(fbUser);
      // Libera a UI ANTES da unificação do cofre local: ela é uma etapa
      // secundária (deduplicada em storage.js) e nunca pode prender o login
      // em "Aguarde..." se o IndexedDB estiver lento ou bloqueado.
      notifyListeners();
      void mergeStorageBestEffort(fbUser.uid, fbUser.email || '');
    } else {
      if (cachedUser && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        // Se estamos online e o SDK Firebase confirmou ausência de sessão ativa (`fbUser === null`),
        // evita manter "sessão fantasma" inválida; preserva `cachedUser` apenas em modo offline!
        cachedUser = null;
        try {
          localStorage.removeItem(SAVED_AUTH_KEY);
        } catch {}
      }
      notifyListeners();
    }
  });
} else {
  liveFirebaseUser = null;
}

setTimeout(() => {
  if (liveFirebaseUser === undefined) {
    liveFirebaseUser = null;
    machineAuthChecked = true;
    notifyListeners();
  }
}, 2800);

const ERROR_MESSAGES = {
  'auth/duplicate-email-blocked':
    'Já existe uma conta cadastrada com este e-mail. Use "Continuar com Google" ou "Entrar" (não é permitido criar duas contas com o mesmo e-mail).',
  'auth/account-exists-with-different-credential':
    'Este e-mail já está vinculado ao login com Google. Toque em "Continuar com Google" para acessar sua conta única.',
  'auth/invalid-email': 'E-mail inválido.',
  'auth/missing-password': 'Digite a senha.',
  'auth/invalid-credential':
    'E-mail ou senha incorretos. Se você criou sua conta com o Google, toque em "Continuar com Google".',
  'auth/user-not-found': 'E-mail ou senha incorretos.',
  'auth/wrong-password':
    'Senha incorreta. Se sua conta usa o Google, toque em "Continuar com Google".',
  'auth/user-disabled': 'Esta conta foi desativada.',
  'auth/email-already-in-use':
    'Já existe uma conta com este e-mail. Entre na sua conta ou toque em "Continuar com Google" — não é permitido criar duas contas para o mesmo e-mail.',
  'auth/weak-password': 'Senha fraca: use pelo menos 6 caracteres.',
  'auth/password-does-not-meet-requirements': 'A senha não atende às regras do projeto.',
  'auth/too-many-requests': 'Muitas tentativas. Aguarde um pouco e tente de novo.',
  'auth/network-request-failed': 'Sem conexão com a internet. Você pode usar o modo local abaixo.',
  'auth/internal-error':
    'O provedor Google não respondeu ao carregar o login. Verifique sua conexão, libere apis.google.com no navegador e tente novamente.',
  'auth/login-timeout':
    'O login demorou demais para responder. Verifique sua conexão — VPN, antivírus ou bloqueadores podem travar o Google/Firebase — e tente novamente, ou use o modo local offline abaixo.',
  'auth/popup-closed-by-user': 'A janela do Google foi fechada antes de concluir.',
  'auth/popup-blocked': 'O navegador bloqueou a janela do Google. Libere pop-ups para continuar.',
  'auth/requires-recent-login':
    'Por segurança, saia e entre novamente na conta antes de encerrá-la definitivamente.',
  'auth/unauthorized-domain':
    'Domínio não autorizado no Firebase. Use localhost, o app instalado ou E-mail e senha.',
  'auth/operation-not-supported-in-this-environment':
    'Ao abrir direto via arquivo (file://), o Google exige servidor local. Abra pelo Farolingo-Desktop.exe ou Farolingo-Android.apk para usar o Google.',
};

const CREDENTIAL_TIMEOUT_MS = 25000;
const MERGE_TIMEOUT_MS = 6000;

/**
 * Nenhuma chamada de autenticação pode ficar pendurada para sempre (rede
 * travada por VPN/antivírus, IndexedDB bloqueado etc.): o botão de login
 * sempre recebe uma resposta — sucesso ou erro explicado — em tempo finito.
 */
export function withTimeout(promise, timeoutMs, makeError) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(makeError()), timeoutMs);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function loginTimeoutError() {
  const err = new Error('Tempo esgotado ao concluir o login.');
  err.code = 'auth/login-timeout';
  return err;
}

/** Unificação do cofre local em segundo plano, com teto de tempo e diagnóstico. */
async function mergeStorageBestEffort(uid, email) {
  try {
    await withTimeout(
      unifyAndRestoreAccountStorage(uid, email || ''),
      MERGE_TIMEOUT_MS,
      () => new Error('Unificação do armazenamento local demorou demais'),
    );
  } catch (err) {
    recordDiagnostic('auth:merge-storage', err?.message || 'Unificação local falhou', 'warn');
  }
}

async function persistAfterLogin(credPromise, { credentialTimeoutMs = CREDENTIAL_TIMEOUT_MS } = {}) {
  const cred =
    credentialTimeoutMs > 0
      ? await withTimeout(credPromise, credentialTimeoutMs, loginTimeoutError)
      : await credPromise;
  if (cred?.user) {
    liveFirebaseUser = cred.user;
    recordKnownEmailLogin(cred.user);
    cachedUser = {
      uid: cred.user.uid,
      email: normalizeAccountEmail(cred.user.email || ''),
      displayName: cred.user.displayName || '',
      providerId: detectProviderId(cred.user),
      isCachedSession: true,
    };
    writeSavedUserToStorage(cred.user);
    // Libera a UI imediatamente; a unificação do cofre roda em segundo plano
    // (deduplicada) e nunca bloqueia a entrada no app.
    notifyListeners();
    void mergeStorageBestEffort(cred.user.uid, cred.user.email || '');
  }
  return cred;
}

let pendingAndroidOAuthResolver = null;

// Se o popup do SDK falhar no carregamento do gapi/iframe (bloqueadores,
// VPN), lembramos para usar direto o fluxo manual sem gapi nos próximos cliques.
let googlePreferManualPopup = false;
const GOOGLE_MANUAL_FALLBACK_CODES = new Set([
  'auth/internal-error',
  'auth/web-storage-unsupported',
  'auth/network-request-failed',
  'auth/operation-not-supported-in-this-environment',
  'auth/invalid-auth-event',
]);

async function applyAndroidBridgeOAuthPayload(rawPayload) {
  const parsed = typeof rawPayload === 'string' ? JSON.parse(rawPayload) : rawPayload;
  if (!parsed?.userJson || !sdk?.restoreUserFromJSON) return null;
  const cleanJson = {
    ...parsed.userJson,
    appName: auth?.name || '[DEFAULT]',
  };
  const cred = await sdk.restoreUserFromJSON(auth, cleanJson);
  await persistAfterLogin(Promise.resolve(cred));
  if (pendingAndroidOAuthResolver) {
    const resolve = pendingAndroidOAuthResolver;
    pendingAndroidOAuthResolver = null;
    resolve(cred);
  }
  return cred;
}

if (typeof window !== 'undefined') {
  window.__onFarolingoAndroidOAuth = (rawStr) => {
    applyAndroidBridgeOAuthPayload(rawStr).catch((err) => {
      recordDiagnostic('auth:android-oauth-bridge', err?.message || 'Falha no retorno OAuth', 'error');
    });
  };
}

function waitForLocalOAuthBridge(sid) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let pollTimer = null;
    let timeoutTimer = null;

    const cleanup = () => {
      settled = true;
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', checkBridgeNow);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', checkBridgeNow);
      }
      if (pendingAndroidOAuthResolver === finishOk) {
        pendingAndroidOAuthResolver = null;
      }
    };

    const finishOk = (cred) => {
      if (settled) return;
      cleanup();
      resolve(cred);
    };

    pendingAndroidOAuthResolver = finishOk;

    async function checkBridgeNow() {
      if (settled) return;
      try {
        const res = await fetch(`/__farolingo_oauth_bridge?sid=${encodeURIComponent(sid)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data?.userJson) {
          const cred = await applyAndroidBridgeOAuthPayload(data);
          if (cred) finishOk(cred);
        }
      } catch {}
    }

    pollTimer = setInterval(checkBridgeNow, 700);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', checkBridgeNow);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', checkBridgeNow);
    }

    // Expira após 3 minutos se o usuário desistir
    timeoutTimer = setTimeout(() => {
      if (!settled) {
        cleanup();
        const err = new Error('Google login timeout');
        err.code = 'auth/popup-closed-by-user';
        reject(err);
      }
    }, 180_000);
  });
}

async function signInWithGoogleViaAndroidBrowser() {
  const sid = generateCryptographicOAuthSid();
  window.FarolingoAndroidBridge.openExternalGoogleAuth(sid);
  return waitForLocalOAuthBridge(sid);
}

export const authService = {
  /** Habilitado tanto no Desktop quanto no APK Android (ambos rodam em http://localhost). */
  canUseGoogle: typeof location !== 'undefined' && location.protocol.startsWith('http'),

  currentUser: () =>
    auth.currentUser ||
    liveFirebaseUser ||
    cachedUser ||
    (getLocalGuestEnabled() ? LOCAL_USER_OBJ : null),

  getKnownEmailsRegistry: () => readKnownEmails(),

  /**
   * Sugestão puramente informativa (não bloqueante) sobre provedor usado anteriormente neste aparelho.
   */
  getSuggestedProviderForEmail(rawEmail) {
    const norm = normalizeAccountEmail(rawEmail);
    if (!norm) return null;
    const entry = readKnownEmails()[norm];
    if (!entry) return null;
    return entry.primaryProvider || (entry.providers && entry.providers[0]) || null;
  },

  handleSessionExpired() {
    if (!auth.currentUser && cachedUser) {
      cachedUser = null;
      clearSavedUserEverywhere();
      pushToast({
        kind: 'warning',
        title: 'Sua sessão expirou',
        message: 'Entre novamente na sua conta para retomar a sincronização na nuvem.',
      });
      notifyListeners();
    }
  },

  onChange(callback) {
    listeners.add(callback);
    const current = resolveEffectiveUser();
    if (current !== undefined) {
      Promise.resolve().then(() => callback(current));
    }
    return () => listeners.delete(callback);
  },

  async signUp(rawEmail, password) {
    const normEmail = normalizeAccountEmail(rawEmail);
    if (!sdk?.createUserWithEmailAndPassword) {
      const err = new Error('Servidor de autenticação indisponível neste ambiente.');
      err.code = 'auth/network-request-failed';
      throw err;
    }
    // O servidor Firebase é a única fonte autoritativa para verificar `auth/email-already-in-use` (A10)
    const cred = await sdk.createUserWithEmailAndPassword(auth, normEmail, password);
    return persistAfterLogin(Promise.resolve(cred));
  },

  signIn: (rawEmail, password) => {
    if (!sdk?.signInWithEmailAndPassword) {
      const err = new Error('Servidor de autenticação indisponível neste ambiente.');
      err.code = 'auth/network-request-failed';
      return Promise.reject(err);
    }
    return persistAfterLogin(
      sdk.signInWithEmailAndPassword(auth, normalizeAccountEmail(rawEmail), password),
    );
  },

  signInWithGoogle: async () => {
    if (
      typeof window !== 'undefined' &&
      typeof window.FarolingoAndroidBridge?.openExternalGoogleAuth === 'function'
    ) {
      return signInWithGoogleViaAndroidBrowser();
    }
    if (typeof location !== 'undefined' && location.hostname === '127.0.0.1') {
      const portPart = location.port ? `:${location.port}` : '';
      const pathAndQuery = `${location.pathname || '/'}${location.search || ''}${location.hash || ''}`;
      window.location.replace(`http://localhost${portPart}${pathAndQuery}`);
      return new Promise(() => {});
    }
    if (isDesktopLocalhost()) {
      // Login DENTRO da janela do app: navega a própria página para a ponte
      // OAuth no modo redirect — nada de abrir o navegador externo
      // (Firefox/Chrome). A ponte autentica, persiste a sessão nesta
      // origem/perfil e volta para '/'; o estado desta página não precisa
      // sobreviver à navegação.
      const sid = generateCryptographicOAuthSid();
      try {
        sessionStorage.setItem('farolingo_oauth_redirect_pending', sid);
      } catch {}
      window.location.href = `/google-auth-bridge.html?sid=${encodeURIComponent(sid)}&platform=desktop&mode=redirect`;
      return new Promise(() => {});
    }
    const provider = new sdk.GoogleAuthProvider();
    if (typeof provider.setCustomParameters === 'function') {
      provider.setCustomParameters({ prompt: 'select_account' });
    }
    // Sem timeout na credencial: o usuário pode levar tempo escolhendo a
    // conta na janela do Google; o teto vale só para rede/persistência.
    if (googlePreferManualPopup) {
      const { user } = await signInWithGoogleManualPopup({ sdk, auth, firebaseConfig });
      return persistAfterLogin(Promise.resolve({ user }), { credentialTimeoutMs: 0 });
    }
    try {
      return await persistAfterLogin(sdk.signInWithPopup(auth, provider), {
        credentialTimeoutMs: 0,
      });
    } catch (sdkErr) {
      // gapi/iframe do SDK bloqueados pelo navegador (muito comum com
      // bloqueadores de script e VPN): cai para o fluxo manual sem gapi.
      if (!GOOGLE_MANUAL_FALLBACK_CODES.has(sdkErr?.code)) throw sdkErr;
      googlePreferManualPopup = true;
      const { user } = await signInWithGoogleManualPopup({ sdk, auth, firebaseConfig });
      return persistAfterLogin(Promise.resolve({ user }), { credentialTimeoutMs: 0 });
    }
  },

  signInLocalDevice() {
    cachedUser = null;
    setLocalGuestEnabled(true);
    if (liveFirebaseUser === undefined) liveFirebaseUser = null;
    machineAuthChecked = true;
    notifyListeners();
  },

  resetPassword: (rawEmail) => {
    if (!sdk?.sendPasswordResetEmail) {
      const err = new Error('Servidor de autenticação indisponível neste ambiente.');
      err.code = 'auth/network-request-failed';
      return Promise.reject(err);
    }
    return withTimeout(
      sdk.sendPasswordResetEmail(auth, normalizeAccountEmail(rawEmail)),
      20000,
      loginTimeoutError,
    );
  },

  /**
   * Restaura e unifica todos os baralhos/progresso espalhados no aparelho para o e-mail atual.
   */
  async restoreAndUnifyCurrentAccount() {
    const user = this.currentUser();
    if (!user) return { unified: false };
    return unifyAndRestoreAccountStorage(user.uid, user.email || '');
  },

  /**
   * Exclui definitivamente a credencial de login ativa no servidor do Firebase
   * (`accounts:delete`). Útil para eliminar uma conta duplicada criada com o mesmo
   * e-mail ou encerrar a conta por completo.
   */
  async deleteCurrentAuthAccount({ wipeLocalData = false } = {}) {
    const fbUser = auth.currentUser || liveFirebaseUser;
    const active = this.currentUser();
    const normEmail = normalizeAccountEmail(active?.email || '');

    if (fbUser && typeof fbUser.getIdToken === 'function') {
      const idToken = await fbUser.getIdToken(true);
      const res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${firebaseConfig.apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        },
      );
      if (!res.ok) {
        let body = null;
        try {
          body = await res.json();
        } catch {}
        const msg = body?.error?.message || '';
        const err = new Error(msg || 'Não foi possível excluir a conta no servidor.');
        if (msg.includes('CREDENTIAL_TOO_OLD_LOGIN_AGAIN')) {
          err.code = 'auth/requires-recent-login';
        }
        throw err;
      }
      removeEmailOrUidFromRegistry(normEmail, fbUser.uid);
    } else if (normEmail) {
      removeEmailOrUidFromRegistry(normEmail, active?.uid);
    }

    if (wipeLocalData) {
      await wipeAllLocalAccountsStorage();
      try {
        localStorage.removeItem(KNOWN_EMAILS_KEY);
      } catch {}
    }

    await this.signOut();
    return { deleted: true };
  },

  /**
   * Limpa todas as sessões, registros de e-mails e cofres locais neste aparelho/máquina.
   */
  async resetAllAccountsOnThisDevice() {
    if (auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
      try {
        const idToken = await auth.currentUser.getIdToken(true);
        await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${firebaseConfig.apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idToken }),
          },
        );
      } catch {}
    }
    await wipeAllLocalAccountsStorage();
    try {
      localStorage.removeItem(KNOWN_EMAILS_KEY);
    } catch {}
    if (isDesktopLocalhost()) {
      fetch('/__farolingo_machine_userdata?uid=known_emails_registry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      }).catch(() => {});
    }
    await this.signOut();
  },

  async signOut() {
    cachedUser = null;
    liveFirebaseUser = null;
    clearSavedUserEverywhere();
    if (sdk && auth.currentUser) {
      try {
        await sdk.signOut(auth);
      } catch {}
    }
    notifyListeners();
  },

  errorMessage: (error) => {
    if (error?.code && ERROR_MESSAGES[error.code]) {
      return ERROR_MESSAGES[error.code];
    }
    recordDiagnostic(
      'auth:unhandled-error',
      `${error?.code || 'unknown'}: ${error?.message || ''}`,
      'warn',
    );
    if (/network|fetch|offline/i.test(String(error?.message || ''))) {
      return 'Sem conexão com a internet no momento. Verifique sua rede ou continue no Modo Local.';
    }
    return 'Não foi possível concluir a autenticação agora. Confira seus dados e tente novamente.';
  },
};

registerOnAG({ authService });
