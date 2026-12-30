import { registerOnAG } from '../env.js';
import {
  LOCAL_MUTATED_EVENT,
  getCanonicalAccountId,
  loadStateAsync,
  mergeLocalAccountStates,
  normalizeAccountEmail,
  saveStateAsync,
} from '../api/storage.js';
import { generateStableId } from '../core/identity.js';
import { mergeAccountStatesBidirectional } from '../core/state-merge.js';
import { authService } from './auth.js';
import { recordDiagnostic } from './diagnostics.js';
import { firebaseConfig } from './firebase-config.js';
import {
  createRealtimeSyncSession,
  getOrCreateRelayPairingSecret,
} from './realtime-relay.js';

/**
 * ============================================================================
 * FAROLINGO — Sincronização Automática em Tempo Real (PC .exe ↔ Web ↔ APK)
 * Arquivo: js/services/cloud-sync.js
 * ============================================================================
 *
 * Onde salva na nuvem (Firestore REST v1):
 *   - Caminho principal unificado por e-mail:
 *     `accounts_by_email/{email_normalizado}/backup/meta` + `chunk_0..N`
 *   - Caminho auxiliar de compatibilidade:
 *     `users/{uid}/backup/meta` + `chunk_0..N`
 *
 * Também mantém espelhamento automático em `%LOCALAPPDATA%\Farolingo\` quando
 * executado pelo `Farolingo-Desktop.exe`.
 */

const CHUNK_CHARS = 250000;
const PUSH_DELAY_MS = 1400;
const PULL_TIMEOUT_MS = 10000;
const LIVE_POLL_INTERVAL_MS = 25000;
const PULLED_EVENT = 'farolingo:cloud-pulled';

export const FIREBASE_FIRESTORE_CONSOLE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore`;

export const FIRESTORE_RULES_TEXT = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // Sincronização unificada por e-mail verificado (PC .exe, Linux, Web e Android .apk)
    match /accounts_by_email/{emailKey}/{document=**} {
      allow read: if request.auth != null
        && request.auth.token.email != null
        && request.auth.token.email_verified == true
        && request.auth.token.email.lower() == emailKey;
      allow write: if request.auth != null
        && request.auth.token.email != null
        && request.auth.token.email_verified == true
        && request.auth.token.email.lower() == emailKey
        && (request.resource == null || request.resource.size() < 950000);
    }

    // Cofre isolado por UID individual (exige e-mail verificado quando houver e-mail)
    match /users/{uid}/{document=**} {
      allow read: if request.auth != null
        && request.auth.uid == uid
        && (request.auth.token.email == null || request.auth.token.email_verified == true);
      allow write: if request.auth != null
        && request.auth.uid == uid
        && (request.auth.token.email == null || request.auth.token.email_verified == true)
        && (request.resource == null || request.resource.size() < 950000);
    }
  }
}`;

let status = {
  connected: false,
  syncing: false,
  lastSyncedAt: null,
  needsFirestoreSetup: false,
  omittedDesktopMirrorMaterials: 0,
  e2eeVaultEnabled: false,
  error: '',
};
let firestoreUnavailableThisSession = false;
const listeners = new Set();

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

function activeDesktopDiskKey() {
  try {
    const u = authService?.currentUser();
    if (!u) return null;
    return getCanonicalAccountId(u.uid, u.email || '').replace(/[^a-zA-Z0-9_-]/g, '_');
  } catch {
    return null;
  }
}

const MAX_DESKTOP_MIRROR_BINARY_CHARS = 4 * 1024 * 1024; // 4 MB por anexo (dentro do teto de 16 MB do servidor C)
const MAX_DESKTOP_MIRROR_TOTAL_CHARS = 11 * 1024 * 1024;

async function mirrorStateToDesktopDisk() {
  if (!isDesktopLocalhost()) return;
  const key = activeDesktopDiskKey();
  if (!key) return;
  try {
    const state = await loadStateAsync();
    let totalBinaryChars = 0;
    let omittedCount = 0;
    const lightMaterials = Array.isArray(state.materials)
      ? state.materials.map((m) => {
          const b64Len = m?.dataBase64 ? m.dataBase64.length : 0;
          if (!b64Len) return m;
          if (
            b64Len > MAX_DESKTOP_MIRROR_BINARY_CHARS ||
            totalBinaryChars + b64Len > MAX_DESKTOP_MIRROR_TOTAL_CHARS
          ) {
            omittedCount++;
            return { ...m, dataBase64: '', omittedLargeBinary: true };
          }
          totalBinaryChars += b64Len;
          return m;
        })
      : state.materials;
    if (status.omittedDesktopMirrorMaterials !== omittedCount) {
      emit({ omittedDesktopMirrorMaterials: omittedCount });
    }
    const lightState =
      omittedCount === 0 ? state : { ...state, materials: lightMaterials };
    await fetch(`/__farolingo_machine_userdata?uid=${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'farolingo-sync-v1', savedAt: Date.now(), state: lightState }),
    });
  } catch (err) {
    recordDiagnostic('sync:desktop-mirror', err?.message || 'Falha no espelho local', 'warn');
  }
}

function scheduleIdleDesktopMirror(delayMs = 4500) {
  if (!isDesktopLocalhost()) return;
  clearTimeout(desktopMirrorTimer);
  desktopMirrorTimer = setTimeout(() => {
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => mirrorStateToDesktopDisk(), { timeout: 3000 });
    } else {
      mirrorStateToDesktopDisk();
    }
  }, delayMs);
}

async function restoreFromDesktopDiskIfLocalEmpty() {
  if (!isDesktopLocalhost()) return false;
  const u = authService?.currentUser();
  if (!u) return false;
  const canonicalDiskKey = activeDesktopDiskKey();
  const candidateKeys = [canonicalDiskKey, u.uid].filter(Boolean);

  try {
    let current = await loadStateAsync();
    let changed = false;

    for (const k of candidateKeys) {
      const res = await fetch(`/__farolingo_machine_userdata?uid=${encodeURIComponent(k)}`);
      if (!res.ok) continue;
      const parsed = await res.json();
      if (parsed?.state && Array.isArray(parsed.state.decks) && localHasProgress(parsed.state)) {
        if (!localHasProgress(current)) {
          current = parsed.state;
          changed = true;
        } else if (k !== canonicalDiskKey) {
          current = mergeLocalAccountStates(current, parsed.state);
          changed = true;
        }
      }
    }

    if (changed) {
      await saveStateAsync(current);
      await mirrorStateToDesktopDisk();
      notifyPulled();
      return true;
    }
  } catch {}
  return false;
}

function emit(patch) {
  status = { ...status, ...patch };
  listeners.forEach((fn) => fn({ ...status }));
}

function subscribeCloudSyncStatus(fn) {
  listeners.add(fn);
  fn({ ...status });
  return () => listeners.delete(fn);
}

// ---------- identificação da conta na nuvem ----------

function currentCloudIdentity() {
  if (firestoreUnavailableThisSession) return null;
  try {
    const u = authService?.currentUser();
    if (!u || u.isLocalOnly || typeof u.getIdToken !== 'function' || !u.uid) return null;
    const email = normalizeAccountEmail(u.email || '');
    return {
      uid: u.uid,
      email,
      metaStorageId: email ? `email:${email}` : u.uid,
      primaryPrefix: email
        ? `accounts_by_email/${encodeURIComponent(email)}/backup`
        : `users/${u.uid}/backup`,
      legacyPrefix: `users/${u.uid}/backup`,
    };
  } catch {
    return null;
  }
}

let memoryDeviceId = '';

function deviceId() {
  try {
    const stored = localStorage.getItem('farolingo_device_id');
    if (stored) return stored;
  } catch {}
  if (!memoryDeviceId) memoryDeviceId = generateStableId('device');
  try {
    localStorage.setItem('farolingo_device_id', memoryDeviceId);
  } catch {}
  return memoryDeviceId;
}

const metaKey = (storageId) => `farolingo_cloud_v1:${storageId}`;

function readLocalMeta(storageId) {
  const base = { lastSyncedCloudAt: 0, dirty: false };
  try {
    return { ...base, ...JSON.parse(localStorage.getItem(metaKey(storageId)) || '{}') };
  } catch {
    return base;
  }
}

function writeLocalMeta(storageId, patch) {
  const next = { ...readLocalMeta(storageId), ...patch };
  try {
    localStorage.setItem(metaKey(storageId), JSON.stringify(next));
  } catch {}
  return next;
}

// ---------- compactação ----------

const canGzip =
  typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

function bytesToBase64(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

const VAULT_PASSPHRASE_KEY = 'farolingo_vault_passphrase_v1';
let cloudVaultPassphrase = '';

// Migra instalações antigas sem manter a senha em storage persistente. A senha
// precisa ser digitada novamente nesta sessão; backups legados continuam legíveis.
try {
  localStorage.removeItem(VAULT_PASSPHRASE_KEY);
} catch {}

export function getCloudVaultPassphrase() {
  return cloudVaultPassphrase;
}

export function setCloudVaultPassphrase(passphrase = '') {
  const clean = String(passphrase || '').trim();
  cloudVaultPassphrase = clean;
  try {
    localStorage.removeItem(VAULT_PASSPHRASE_KEY);
  } catch {}
  emit({ e2eeVaultEnabled: Boolean(clean) });
  return Boolean(clean);
}

function requireCloudVaultPassphrase() {
  const passphrase = getCloudVaultPassphrase();
  if (!passphrase) {
    const err = new Error(
      'A senha-mestra E2EE é obrigatória para novos backups na nuvem. Informe-a em Ajustes → Nuvem & Privacidade.',
    );
    err.code = 'E2EE_VAULT_PASSPHRASE_REQUIRED';
    throw err;
  }
  return passphrase;
}

async function deriveVaultAesKey(passphrase, saltBytes) {
  const keyMat = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100000, hash: 'SHA-256' },
    keyMat,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function hexFromBytes(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function bytesFromHex(hex) {
  const clean = String(hex || '').trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

async function encodePayload(text) {
  // Não há fallback plaintext para novos envios: até mesmo gzip seria legível
  // por Anyone com acesso autenticado ao Firestore.
  const vaultPass = requireCloudVaultPassphrase();
  let rawBytes;
  let compressed = false;
  if (canGzip) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    rawBytes = new Uint8Array(await new Response(stream).arrayBuffer());
    compressed = true;
  } else {
    rawBytes = new TextEncoder().encode(text);
  }

  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('Este navegador não oferece Web Crypto para criptografar o backup E2EE.');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveVaultAesKey(vaultPass, salt);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, rawBytes);
  const combined = new Uint8Array(12 + cipherBuf.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(cipherBuf), 12);
  return {
    encoding: `aes256gcm-${compressed ? 'gzip' : 'utf8'}-v1:${hexFromBytes(salt)}`,
    data: bytesToBase64(combined),
  };
}

async function decodePayload(data, encoding) {
  if (typeof encoding === 'string' && encoding.startsWith('aes256gcm-')) {
    const vaultPass = getCloudVaultPassphrase();
    if (!vaultPass) {
      throw new Error(
        'Este cofre na nuvem está protegido por Senha-Mestra E2EE. Informe sua senha em Ajustes → Nuvem & Privacidade.',
      );
    }
    const [, saltHex = ''] = encoding.split(':');
    const isGzip = encoding.includes('-gzip-');
    const packet = base64ToBytes(data);
    if (packet.length < 29) throw new Error('Pacote criptografado inválido.');
    const iv = packet.subarray(0, 12);
    const cipher = packet.subarray(12);
    const aesKey = await deriveVaultAesKey(vaultPass, bytesFromHex(saltHex));
    let plainBuf;
    try {
      plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipher);
    } catch {
      throw new Error('Senha-Mestra E2EE incorreta para descriptografar o cofre na nuvem.');
    }
    if (!isGzip) return new TextDecoder().decode(plainBuf);
    if (!canGzip) throw new Error('Este navegador não suporta descompactação gzip.');
    const stream = new Blob([new Uint8Array(plainBuf)])
      .stream()
      .pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).text();
  }

  if (encoding !== 'gzip-base64') return data;
  if (!canGzip) throw new Error('Este navegador não consegue abrir o backup compactado.');
  const stream = new Blob([base64ToBytes(data)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).text();
}

// ---------- Firestore (REST) ----------

const docRoot = () => `projects/${firebaseConfig.projectId}/databases/(default)/documents`;
const restBase = () => `https://firestore.googleapis.com/v1/${docRoot()}`;
const isMissingDatabase = (body) =>
  /database/i.test(body?.error?.message || '') && /exist/i.test(body?.error?.message || '');

function friendlyHttpError(httpStatus, body) {
  const msg = body?.error?.message || '';
  if (httpStatus === 403 || body?.error?.status === 'PERMISSION_DENIED') {
    return 'Falta publicar as regras do arquivo firestore.rules na aba Regras do Console do Firebase.';
  }
  if (httpStatus === 404 && isMissingDatabase(body)) {
    return 'O banco Firestore ainda não foi ativado no Console do Firebase (Firestore Database → Criar banco de dados).';
  }
  if (httpStatus === 401) return 'Sessão expirada. Saia e entre novamente.';
  return `Falha ao falar com a nuvem (${httpStatus}${msg ? `: ${msg}` : ''}).`;
}

async function firestoreFetch(url, options = {}) {
  const user = authService?.currentUser();
  if (!user) throw new Error('Nenhum usuário conectado.');
  const token = await user.getIdToken();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  return { res, body };
}

const num = (field) => Number(field?.integerValue ?? field?.doubleValue ?? 0);

async function fetchRemoteMetaAtPrefix(prefix, { throwOnSetupNeeded = false } = {}) {
  const { res, body } = await firestoreFetch(`${restBase()}/${prefix}/meta`);
  if (res.status === 404 && !isMissingDatabase(body)) return { found: false, meta: null };
  if (res.status === 403 || (res.status === 404 && isMissingDatabase(body))) {
    if (throwOnSetupNeeded) {
      const err = new Error(friendlyHttpError(res.status, body));
      err.needsSetup = true;
      throw err;
    }
    return { found: false, meta: null, blockedByRulesOrDb: true };
  }
  if (!res.ok) throw new Error(friendlyHttpError(res.status, body));
  const f = body.fields || {};
  return {
    found: true,
    meta: {
      prefix,
      updatedAt: num(f.updatedAt),
      chunks: num(f.chunks),
      encoding: f.encoding?.stringValue || 'json',
      deviceId: f.deviceId?.stringValue || '',
    },
  };
}

/**
 * Busca metadados da nuvem priorizando o caminho canônico por e-mail e caindo
 * automaticamente para `users/{uid}/backup` caso as regras antigas estejam ativas.
 */
async function resolveBestRemoteMeta(identity, { throwOnSetupNeeded = false } = {}) {
  const primary = await fetchRemoteMetaAtPrefix(identity.primaryPrefix, { throwOnSetupNeeded: false });
  if (primary.found && primary.meta) {
    return { activePrefix: identity.primaryPrefix, meta: primary.meta };
  }

  // Se `accounts_by_email` foi recusado (regra antiga só tem `users/{uid}`) ou ainda está vazio,
  // consulta também `users/{uid}/backup` para total compatibilidade!
  if (identity.legacyPrefix !== identity.primaryPrefix) {
    const legacy = await fetchRemoteMetaAtPrefix(identity.legacyPrefix, { throwOnSetupNeeded });
    if (legacy.found && legacy.meta) {
      return {
        activePrefix: primary.blockedByRulesOrDb ? identity.legacyPrefix : identity.primaryPrefix,
        downloadPrefix: identity.legacyPrefix,
        meta: legacy.meta,
      };
    }
    if (!legacy.blockedByRulesOrDb) {
      return {
        activePrefix: primary.blockedByRulesOrDb ? identity.legacyPrefix : identity.primaryPrefix,
        meta: null,
      };
    }
  }

  if (primary.blockedByRulesOrDb) {
    firestoreUnavailableThisSession = true;
    // Se o canal em tempo real criptografado já estiver ativo, não incomoda o usuário com erro técnico
    if (!realtimeSession?.isConnected()) {
      emit({ needsFirestoreSetup: true, error: '' });
    }
    if (throwOnSetupNeeded) {
      await fetchRemoteMetaAtPrefix(identity.legacyPrefix, { throwOnSetupNeeded: true });
    }
    return null;
  }

  return { activePrefix: identity.primaryPrefix, meta: null };
}

async function downloadState(prefix, meta) {
  const names = Array.from(
    { length: meta.chunks },
    (_, i) => `${docRoot()}/${prefix}/chunk_${i}`,
  );
  const byName = new Map();
  const BATCH_GET_SIZE = 10;
  for (let i = 0; i < names.length; i += BATCH_GET_SIZE) {
    const slice = names.slice(i, i + BATCH_GET_SIZE);
    const { res, body } = await firestoreFetch(`${restBase()}:batchGet`, {
      method: 'POST',
      body: JSON.stringify({ documents: slice }),
    });
    if (!res.ok) throw new Error(friendlyHttpError(res.status, body));
    for (const item of Array.isArray(body) ? body : []) {
      if (item.found) byName.set(item.found.name, item.found.fields?.data?.stringValue || '');
    }
  }
  const parts = names.map((n) => byName.get(n));
  if (parts.some((p) => p === undefined)) {
    throw new Error('Backup na nuvem incompleto. Tente sincronizar novamente.');
  }
  const text = await decodePayload(parts.join(''), meta.encoding);
  const parsed = JSON.parse(text);
  if (!parsed?.state || !Array.isArray(parsed.state.decks)) {
    throw new Error('Backup na nuvem inválido.');
  }
  return parsed.state;
}

// ---------- mesclagem determinística bidirecional ----------

function mergeStates(local, remote) {
  return mergeAccountStatesBidirectional(local, remote);
}

const localHasProgress = (state) =>
  (state.cards || []).length > 0 ||
  (state.decks || []).length > 0 ||
  (state.materials || []).length > 0 ||
  (state.revlog || []).length > 0 ||
  Boolean(state.profile?.onboarding_completed);

// ---------- baixar ----------

let pulling = null;

function notifyPulled() {
  try {
    window.dispatchEvent(new Event(PULLED_EVENT));
  } catch {}
}

/** Retorna true se o estado local foi alterado com dados da nuvem. */
function pullFromCloud({ throwOnSetupNeeded = false } = {}) {
  if (pulling) return pulling;
  pulling = (async () => {
    const identity = currentCloudIdentity();
    if (!identity) return false;
    emit({ syncing: true, error: '' });
    try {
      const resolved = await resolveBestRemoteMeta(identity, { throwOnSetupNeeded });
      if (!resolved || firestoreUnavailableThisSession) {
        return false;
      }

      const remote = resolved.meta;
      const local = readLocalMeta(identity.metaStorageId);
      const state = await loadStateAsync();
      emit({ connected: true, needsFirestoreSetup: false });

      if (!remote) {
        if (local.dirty || localHasProgress(state)) schedulePush(250);
        return false;
      }

      if (remote.updatedAt === local.lastSyncedCloudAt) {
        if (local.dirty) schedulePush(250);
        emit({ lastSyncedAt: remote.updatedAt });
        return false;
      }

      const remoteState = await downloadState(resolved.downloadPrefix || resolved.activePrefix, remote);
      const unsynced =
        local.dirty || (local.lastSyncedCloudAt === 0 && localHasProgress(state));

      if (!unsynced) {
        await saveStateAsync(remoteState, { fromRemoteSync: true });
        writeLocalMeta(identity.metaStorageId, { lastSyncedCloudAt: remote.updatedAt, dirty: false });
      } else {
        mergeStates(state, remoteState);
        await saveStateAsync(state, { fromRemoteSync: true });
        writeLocalMeta(identity.metaStorageId, { dirty: true });
        schedulePush(250);
      }
      await mirrorStateToDesktopDisk();
      emit({ lastSyncedAt: remote.updatedAt });
      notifyPulled();
      return true;
    } catch (err) {
      if (throwOnSetupNeeded) throw err;
      console.error('Farolingo: falha ao baixar da nuvem', err);
      emit({ error: err.message || 'Falha ao sincronizar.' });
      return false;
    } finally {
      emit({ syncing: false });
      pulling = null;
    }
  })();
  return pulling;
}

/** Usado na abertura do app: restaura cópia da máquina (no .exe) e sincroniza nuvem quando disponível. */
async function autoPullAndMergeFromCloudOnBoot() {
  ensureRealtimeRelayForCurrentUser();
  const restoredLocal = await restoreFromDesktopDiskIfLocalEmpty();
  const pulledCloud = await Promise.race([
    pullFromCloud(),
    new Promise((resolve) => setTimeout(() => resolve(false), PULL_TIMEOUT_MS)),
  ]);
  return Boolean(restoredLocal || pulledCloud);
}

// ---------- canal criptografado em tempo real (MQTT-WSS + WebRTC P2P) ----------

let realtimeSession = null;
let realtimeSessionKey = '';
let realtimePushTimer = null;
let initialConnectPushTimer = null;
let pendingRealtimePush = false;

async function pushRealtimeNow() {
  clearTimeout(realtimePushTimer);
  if (!realtimeSession || !realtimeSession.isConnected()) {
    pendingRealtimePush = true;
    return false;
  }
  try {
    emit({ syncing: true, error: '' });
    const state = await loadStateAsync();
    const ok = await realtimeSession.publishState(state);
    if (ok) {
      pendingRealtimePush = false;
      emit({
        connected: true,
        needsFirestoreSetup: false,
        lastSyncedAt: Date.now(),
        error: '',
      });
    } else {
      pendingRealtimePush = true;
    }
    return ok;
  } catch {
    pendingRealtimePush = true;
    return false;
  } finally {
    emit({ syncing: false });
  }
}

function scheduleRealtimePush(delayMs = 450) {
  pendingRealtimePush = true;
  clearTimeout(realtimePushTimer);
  realtimePushTimer = setTimeout(() => {
    pushRealtimeNow();
  }, delayMs);
  if (typeof realtimePushTimer?.unref === 'function') {
    realtimePushTimer.unref();
  }
}

function ensureRealtimeRelayForCurrentUser() {
  if (typeof WebSocket === 'undefined') return;
  const u = authService?.currentUser();
  const isSignedAccount =
    u && !u.isLocal && !u.isLocalOnly && u.uid && u.uid !== 'local-device';

  if (!isSignedAccount) {
    if (realtimeSession) {
      realtimeSession.destroy();
      realtimeSession = null;
      realtimeSessionKey = '';
    }
    return;
  }

  const pairingSecret = getOrCreateRelayPairingSecret(u.uid);
  const currentDeviceId = deviceId();
  const nextKey = `${u.uid}::${normalizeAccountEmail(u.email || '')}::${pairingSecret}::${currentDeviceId}`;
  if (realtimeSession && realtimeSessionKey === nextKey) {
    return;
  }

  if (realtimeSession) {
    realtimeSession.destroy();
    realtimeSession = null;
  }
  realtimeSessionKey = nextKey;

  realtimeSession = createRealtimeSyncSession({
    uid: u.uid,
    email: u.email || '',
    deviceId: currentDeviceId,
    getLocalState: () => loadStateAsync(),
    onConnectionChange: (isConn) => {
      if (isConn) {
        emit({ connected: true, needsFirestoreSetup: false, error: '' });
        // Aguarda 650ms para absorver e mesclar eventuais pacotes retidos do outro aparelho
        // ANTES de publicar o estado local mesclado, evitando sobrescrever edições remotas!
        clearTimeout(initialConnectPushTimer);
        initialConnectPushTimer = setTimeout(async () => {
          try {
            const st = await loadStateAsync();
            if (pendingRealtimePush || localHasProgress(st)) {
              await pushRealtimeNow();
            }
          } catch {}
        }, 650);
        if (typeof initialConnectPushTimer?.unref === 'function') {
          initialConnectPushTimer.unref();
        }
      } else if (firestoreUnavailableThisSession) {
        emit({ connected: false });
      }
    },
    onRemoteState: async (remoteState) => {
      try {
        const localState = await loadStateAsync();
        const computeUiSig = (st) =>
          JSON.stringify({
            d: (st.decks || []).map((x) => [x.uid, x.title, x.exam_mode, x.updated_at_ms]),
            c: (st.cards || []).map((x) => [
              x.uid,
              x.front,
              x.back,
              x.updated_at_ms,
              x.fsrs_updated_at_ms,
              x.last_review_ms,
              x.due_ms,
              x.scheduled_new_ms,
              x.suspended,
              x.flag,
              x.buried_until_day,
            ]),
            m: (st.materials || []).map((x) => [
              x.uid,
              x.title,
              x.folder,
              x.updated_at_ms,
              Boolean(x.dataBase64),
            ]),
            mf: st.materialFolders || [],
            fm: st.folderMeta || {},
            ep: st.examPlans || {},
            vac: st.vacation || null,
            tr: [
              (st.trash?.decks || []).length,
              (st.trash?.cards || []).length,
              (st.trash?.materials || []).length,
              Number(st.trashEmptiedAtMs || 0),
            ],
            xp: st.profile?.xp_total || 0,
            strk: st.profile?.streak_days || 0,
            pu: st.profile?.updated_at_ms || 0,
          });

        const beforeSig = computeUiSig(localState);

        mergeStates(localState, remoteState);

        const afterSig = computeUiSig(localState);

        await saveStateAsync(localState, { fromRemoteSync: true });
        await mirrorStateToDesktopDisk();
        emit({
          connected: true,
          needsFirestoreSetup: false,
          lastSyncedAt: Date.now(),
          error: '',
        });
        if (beforeSig !== afterSig) {
          notifyPulled();
        }
      } catch (err) {
        console.warn('Farolingo: falha ao aplicar atualização em tempo real', err);
        throw err;
      }
    },
    onRemoteMaterialBinary: async (materialUid, fullBase64) => {
      try {
        const localState = await loadStateAsync();
        const target = (localState.materials || []).find((m) => m.uid === materialUid);
        if (target && !target.dataBase64 && fullBase64) {
          target.dataBase64 = fullBase64;
          delete target.omittedLargeBinary;
          await saveStateAsync(localState, { fromRemoteSync: true });
          await mirrorStateToDesktopDisk();
          notifyPulled();
        }
      } catch {}
    },
  });
}

/** Encerra o canal antigo e deriva uma nova sessão com a chave atual. */
export function restartRealtimeRelayForCurrentUser() {
  if (realtimeSession) realtimeSession.destroy();
  realtimeSession = null;
  realtimeSessionKey = '';
  clearTimeout(realtimePushTimer);
  clearTimeout(initialConnectPushTimer);
  realtimePushTimer = null;
  initialConnectPushTimer = null;
  pendingRealtimePush = true;
  ensureRealtimeRelayForCurrentUser();
}

// ---------- enviar ----------

let pushTimer = null;
let desktopMirrorTimer = null;
let pushing = false;
let pushAgain = false;
let changeCounter = 0;

function schedulePush(delay = PUSH_DELAY_MS) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, delay);
}

/** Chamada automaticamente após salvar alterações locais (e compatível com chamadas diretas). */
function scheduleBackgroundCloudPush() {
  if (isDesktopLocalhost()) {
    scheduleIdleDesktopMirror(4500);
  }
  ensureRealtimeRelayForCurrentUser();
  if (realtimeSession) {
    scheduleRealtimePush(450);
  }
  const identity = currentCloudIdentity();
  if (!identity) return;
  changeCounter++;
  writeLocalMeta(identity.metaStorageId, { dirty: true });
  if (!firestoreUnavailableThisSession) {
    schedulePush();
  }
}

async function pushNow({ throwOnError = false } = {}) {
  clearTimeout(pushTimer);
  const identity = currentCloudIdentity();
  if (!identity) return false;
  if (pushing) {
    pushAgain = true;
    return false;
  }
  pushing = true;
  emit({ syncing: true, error: '' });
  try {
    const resolved = await resolveBestRemoteMeta(identity, { throwOnSetupNeeded: throwOnError });
    if (!resolved || firestoreUnavailableThisSession) return false;

    const targetPrefix = resolved.activePrefix;
    const remote = resolved.meta;
    const local = readLocalMeta(identity.metaStorageId);
    if (
      remote &&
      remote.updatedAt !== local.lastSyncedCloudAt &&
      remote.deviceId !== deviceId()
    ) {
      await pullFromCloud();
    }

    const counterAtStart = changeCounter;
    const state = await loadStateAsync();
    const { encoding, data } = await encodePayload(
      JSON.stringify({ format: 'farolingo-sync-v1', savedAt: Date.now(), state }),
    );

    const latestCheck = await fetchRemoteMetaAtPrefix(targetPrefix);
    const oldChunks = latestCheck.meta?.chunks || 0;
    const pieces = [];
    for (let i = 0; i < data.length; i += CHUNK_CHARS) pieces.push(data.slice(i, i + CHUNK_CHARS));
    if (pieces.length === 0) pieces.push('');
    const updatedAt = Math.max(Date.now(), (latestCheck.meta?.updatedAt || remote?.updatedAt || 0) + 1);

    const writes = pieces.map((piece, i) => ({
      update: {
        name: `${docRoot()}/${targetPrefix}/chunk_${i}`,
        fields: { data: { stringValue: piece } },
      },
    }));
    for (let i = pieces.length; i < oldChunks; i++) {
      writes.push({ delete: `${docRoot()}/${targetPrefix}/chunk_${i}` });
    }
    writes.push({
      update: {
        name: `${docRoot()}/${targetPrefix}/meta`,
        fields: {
          updatedAt: { integerValue: String(updatedAt) },
          chunks: { integerValue: String(pieces.length) },
          encoding: { stringValue: encoding },
          deviceId: { stringValue: deviceId() },
          schema: { integerValue: '2' },
        },
      },
    });

    // Envia chunks em lotes seguros (evita limite de 10 MB por chamada HTTP quando há PDFs grandes)
    const COMMIT_BATCH_SIZE = 8;
    for (let i = 0; i < writes.length; i += COMMIT_BATCH_SIZE) {
      const batchWrites = writes.slice(i, i + COMMIT_BATCH_SIZE);
      const { res, body } = await firestoreFetch(`${restBase()}:commit`, {
        method: 'POST',
        body: JSON.stringify({ writes: batchWrites }),
      });
      if (!res.ok) throw new Error(friendlyHttpError(res.status, body));
    }

    writeLocalMeta(identity.metaStorageId, {
      lastSyncedCloudAt: updatedAt,
      dirty: changeCounter !== counterAtStart,
    });
    emit({ connected: true, needsFirestoreSetup: false, lastSyncedAt: updatedAt, error: '' });
    return true;
  } catch (err) {
    if (throwOnError) throw err;
    console.error('Farolingo: falha ao enviar para a nuvem', err);
    emit({ error: err.message || 'Falha ao sincronizar.' });
    pushAgain = false;
    schedulePush(30000);
    return false;
  } finally {
    pushing = false;
    emit({ syncing: false });
    if (pushAgain) {
      pushAgain = false;
      schedulePush(300);
    }
  }
}

/**
 * Testa/ativa manualmente a sincronização na nuvem (usado no Guia de 1 Passo da aba Backup
 * e no botão Sincronizar do Onigiri).
 */
export async function syncCloudNowManual() {
  const u = authService?.currentUser();
  if (!u || u.isLocal || u.isLocalOnly || !u.uid || u.uid === 'local-device') {
    throw new Error('Entre com sua conta Google ou E-mail para sincronizar automaticamente entre aparelhos.');
  }

  ensureRealtimeRelayForCurrentUser();
  realtimeSession?.reconnectNow();
  const pushedRealtime = await pushRealtimeNow();

  firestoreUnavailableThisSession = false;
  if (typeof u.getIdToken === 'function') {
    try {
      await pullFromCloud({ throwOnSetupNeeded: !pushedRealtime && !realtimeSession?.isConnected() });
      await pushNow({ throwOnError: !pushedRealtime && !realtimeSession?.isConnected() });
    } catch (err) {
      if (!pushedRealtime && !realtimeSession?.isConnected()) {
        throw err;
      }
    }
  }

  notifyPulled();
  return {
    ok: true,
    syncedAt: Date.now(),
  };
}

export function getCloudSyncSnapshot() {
  return { ...status };
}

// ---------- sincronização contínua em tempo real (eventos locais + auth + foco + rede) ----------

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  // Qualquer alteração salva em IndexedDB dispara envio instantâneo automaticamente
  window.addEventListener(LOCAL_MUTATED_EVENT, () => {
    scheduleBackgroundCloudPush();
  });

  // Conecta/atualiza o canal em tempo real assim que a conta logada fica pronta
  // (inclusive quando o SDK Firebase resolve o token alguns ms após o cache inicial)
  if (typeof authService?.onChange === 'function') {
    let hadLiveToken = false;
    authService.onChange((user) => {
      ensureRealtimeRelayForCurrentUser();
      const nowHasLiveToken = Boolean(user && typeof user.getIdToken === 'function');
      if (nowHasLiveToken && !hadLiveToken) {
        hadLiveToken = true;
        if (!firestoreUnavailableThisSession) {
          pullFromCloud();
        }
      } else if (!user || user.isLocal) {
        hadLiveToken = false;
      }
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (pendingRealtimePush) pushRealtimeNow();
      const identity = currentCloudIdentity();
      if (identity && readLocalMeta(identity.metaStorageId).dirty && !firestoreUnavailableThisSession) {
        pushNow();
      }
    } else {
      ensureRealtimeRelayForCurrentUser();
      realtimeSession?.reconnectNow();
      const identity = currentCloudIdentity();
      if (identity && !firestoreUnavailableThisSession && !readLocalMeta(identity.metaStorageId).dirty && !pushing) {
        pullFromCloud();
      }
    }
  });

  window.addEventListener('online', () => {
    firestoreUnavailableThisSession = false;
    ensureRealtimeRelayForCurrentUser();
    realtimeSession?.reconnectNow();
    if (pendingRealtimePush) scheduleRealtimePush(250);
    const identity = currentCloudIdentity();
    if (identity) {
      if (readLocalMeta(identity.metaStorageId).dirty) schedulePush(400);
      else pullFromCloud();
    }
  });

  // Mantém Desktop (.exe) e Celular (.apk) sincronizados continuamente enquanto abertos
  const liveSyncTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    ensureRealtimeRelayForCurrentUser();
    if (realtimeSession && !realtimeSession.isConnected()) {
      realtimeSession.reconnectNow();
    } else if (pendingRealtimePush && realtimeSession?.isConnected()) {
      pushRealtimeNow();
    }
    const identity = currentCloudIdentity();
    if (!identity || pushing || pulling || firestoreUnavailableThisSession) return;
    if (status.connected && !readLocalMeta(identity.metaStorageId).dirty) {
      pullFromCloud();
    }
  }, LIVE_POLL_INTERVAL_MS);
  if (liveSyncTimer && typeof liveSyncTimer.unref === 'function') {
    liveSyncTimer.unref();
  }
}

try {
  localStorage.removeItem('farolingo_cloud_config_v1');
  localStorage.removeItem('farolingo_cloud_session_v1');
} catch {}

emit({ e2eeVaultEnabled: Boolean(getCloudVaultPassphrase()) });

registerOnAG({
  CLOUD_PULLED_EVENT: PULLED_EVENT,
  FIREBASE_FIRESTORE_CONSOLE_URL,
  FIRESTORE_RULES_TEXT,
  autoPullAndMergeFromCloudOnBoot,
  getCloudSyncSnapshot,
  getCloudVaultPassphrase,
  scheduleBackgroundCloudPush,
  setCloudVaultPassphrase,
  subscribeCloudSyncStatus,
  syncCloudNowManual,
});

export {
  PULLED_EVENT as CLOUD_PULLED_EVENT,
  autoPullAndMergeFromCloudOnBoot,
  decodePayload as decodeCloudPayload,
  encodePayload as encodeCloudPayload,
  scheduleBackgroundCloudPush,
  subscribeCloudSyncStatus,
};
