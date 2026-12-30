/**
 * ============================================================================
 * FAROLINGO — Armazenamento Local Unificado por E-mail (IndexedDB)
 * Arquivo: js/api/storage.js
 * ============================================================================
 *
 * Regra central de identidade:
 *   - Nunca separa baralhos/progresso em duas contas diferentes quando o e-mail
 *     é o mesmo (ex.: entrar com Google vs. entrar com E-mail/Senha).
 *   - Toda conta com e-mail usa a chave canônica `main_state:email:<email_normalizado>`.
 *   - Ao entrar, consolida e restaura automaticamente quaisquer dados anteriores
 *     salvos sob `main_state:<uid_antigo>`, `main_state` ou `local-device`,
 *     eliminando chaves duplicadas.
 */

import { registerOnAG } from '../env.js';
import { isCardBuriedToday } from '../core/anki-power-features.js';
import { normalizeHydratedCardFields } from '../core/card-fields.js';
import {
  calculateRetrievability,
  previewCardIntervals,
  reconcileStreakFromRevlog,
} from '../core/fsrs.js';
import {
  ensureStableSyncIds,
  mergeAccountStatesBidirectional,
} from '../core/state-merge.js';
import { quarantineOrphanCards, validateStateIntegrity } from '../core/state-integrity.js';
import { pushToast, recordDiagnostic } from '../services/diagnostics.js';

export const LOCAL_MUTATED_EVENT = 'farolingo:local-mutated';
export const CURRENT_SCHEMA_VERSION = 4;

const LEGACY_STORAGE_KEY = 'farolingo_portable_db_v1';
const IDB_LS_FALLBACK_PREFIX = 'farolingo_idb_fb_v2:';
const IDB_SNAPSHOT_PREFIX = 'safety_snapshot_v1:';
const IDB_NAME = 'farolingo_idb_v2';
const IDB_STORE = 'kv';
const IDB_MAIN_KEY = 'main_state';
const IDB_OWNER_KEY = 'owner_uid';
const IDB_KNOWN_EMAIL_MAP_KEY = 'uid_to_email_map_v1';

const TAB_INSTANCE_ID = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

let userKey = null;
let currentCanonicalId = null;
let memoryCache = null;
let cachedIdbPromise = null;
let writeQueuePromise = Promise.resolve();
let lastStorageError = null;
let lastSuccessfulSaveMs = 0;

let storageBroadcastChannel = null;
try {
  if (typeof BroadcastChannel !== 'undefined') {
    storageBroadcastChannel = new BroadcastChannel('farolingo_state_sync_v1');
    // No Node, um BroadcastChannel ativo mantém o event loop aberto. No navegador
    // ele continua ativo normalmente para sincronizar abas.
    if (typeof storageBroadcastChannel.unref === 'function') storageBroadcastChannel.unref();
    storageBroadcastChannel.onmessage = (ev) => {
      const msg = ev?.data;
      if (!msg || msg.tabId === TAB_INSTANCE_ID || !userKey || msg.userKey !== userKey) return;
      // Outra aba gravou no mesmo cofre: invalida o cache em memória para não sobrescrever com estado velho
      memoryCache = null;
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('farolingo:cross-tab-sync'));
      }
    };
  }
} catch {}

export function getStorageHealthStatus() {
  return {
    canonicalId: currentCanonicalId,
    userKey,
    schemaVersion: memoryCache?.schemaVersion || CURRENT_SCHEMA_VERSION,
    lastSuccessfulSaveMs,
    lastStorageError,
  };
}

export function normalizeAccountEmail(email = '') {
  return String(email || '').trim().toLowerCase();
}

export function getCanonicalAccountId(uid, email = '') {
  const normEmail = normalizeAccountEmail(email);
  if (normEmail && normEmail.includes('@')) {
    return `email:${normEmail}`;
  }
  return String(uid || 'local-device');
}

// Se a abertura do IndexedDB travar (outra aba/conexão segurando o banco),
// rejeitamos rápido e entramos em cooldown: sem isso, cada operação relia a
// abertura bloqueada e o login ficava pendurado para sempre em "Aguarde...".
let idbUnavailableUntilMs = 0;

function openIdb() {
  if (typeof indexedDB === 'undefined') {
    cachedIdbPromise = null;
    return Promise.reject(new Error('IndexedDB indisponível'));
  }
  if (Date.now() < idbUnavailableUntilMs) {
    return Promise.reject(new Error('IndexedDB temporariamente indisponível'));
  }
  if (cachedIdbPromise) return cachedIdbPromise;
  const p = new Promise((resolve, reject) => {
    let settled = false;
    let openTimer = null;
    let blockedTimer = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (openTimer) clearTimeout(openTimer);
      if (blockedTimer) clearTimeout(blockedTimer);
      idbUnavailableUntilMs = Date.now() + 30000;
      cachedIdbPromise = null;
      reject(err);
    };
    const req = indexedDB.open(IDB_NAME, 1);
    openTimer = setTimeout(() => fail(new Error('IndexedDB demorou demais para abrir')), 4000);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => {
      if (settled) {
        try {
          req.result.close();
        } catch {}
        return;
      }
      settled = true;
      if (openTimer) clearTimeout(openTimer);
      if (blockedTimer) clearTimeout(blockedTimer);
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {}
        cachedIdbPromise = null;
      };
      db.onclose = () => {
        cachedIdbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => fail(req.error || new Error('IndexedDB falhou ao abrir'));
    req.onblocked = () => {
      // Graça curta: se outra conexão liberar, o sucesso chega antes; senão
      // rejeitamos e os chamadores caem para o fallback em localStorage.
      if (blockedTimer) clearTimeout(blockedTimer);
      blockedTimer = setTimeout(
        () => fail(new Error('IndexedDB bloqueado por outra conexão')),
        1200,
      );
    };
  });
  cachedIdbPromise = p.catch((err) => {
    cachedIdbPromise = null;
    throw err;
  });
  return cachedIdbPromise;
}

const IDB_OP_TIMEOUT_MS = 4000;

/** Nenhuma operação no IndexedDB pode pendurar o chamador para sempre. */
function withIdbTimeout(promise, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Tempo esgotado no IndexedDB: ${label}`)),
      IDB_OP_TIMEOUT_MS,
    );
    promise.then(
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

function quarantineCorruptRawString(sourceKey, rawText, parseErr) {
  const quarantineKey = `${IDB_LS_FALLBACK_PREFIX}${sourceKey}.corrupt-${Date.now()}`;
  try {
    if (typeof localStorage !== 'undefined' && rawText) {
      localStorage.setItem(quarantineKey, rawText);
    }
  } catch {}
  recordDiagnostic(
    'storage:corrupt-quarantine',
    `JSON inválido em ${sourceKey} isolado em ${quarantineKey}: ${parseErr?.message || 'erro de sintaxe'}`,
    'error',
  );
  pushToast({
    kind: 'warning',
    title: 'Dados corrompidos isolados com segurança',
    message:
      'Detectamos uma gravação incompleta e guardamos uma cópia de segurança para recuperação em Ajustes.',
  });
}

function readScopedLocalFallback(key) {
  let raw = null;
  try {
    raw = localStorage.getItem(`${IDB_LS_FALLBACK_PREFIX}${key}`);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    quarantineCorruptRawString(key, raw, err);
    try {
      localStorage.removeItem(`${IDB_LS_FALLBACK_PREFIX}${key}`);
    } catch {}
    return null;
  }
}

async function idbGet(key) {
  try {
    const db = await openIdb();
    const fromIdb = await withIdbTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const r = tx.objectStore(IDB_STORE).get(key);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => reject(r.error);
      }),
      'get',
    );
    if (fromIdb !== null && fromIdb !== undefined) return fromIdb;
    return readScopedLocalFallback(key);
  } catch {
    return readScopedLocalFallback(key);
  }
}

async function idbSet(key, value) {
  try {
    const db = await openIdb();
    await withIdbTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const r = tx.objectStore(IDB_STORE).put(value, key);
        r.onsuccess = () => resolve(true);
        r.onerror = () => reject(r.error);
      }),
      'set',
    );
    lastStorageError = null;
    lastSuccessfulSaveMs = Date.now();
    try {
      localStorage.removeItem(`${IDB_LS_FALLBACK_PREFIX}${key}`);
    } catch {}
  } catch (idbErr) {
    try {
      // Escopo isolado por chave (`key`) — nunca grava no LEGACY_STORAGE_KEY global
      localStorage.setItem(`${IDB_LS_FALLBACK_PREFIX}${key}`, JSON.stringify(value));
      lastStorageError = null;
      lastSuccessfulSaveMs = Date.now();
    } catch (lsErr) {
      const errMsg = lsErr?.message || idbErr?.message || ' QuotaExceededError';
      lastStorageError = {
        atMs: Date.now(),
        key,
        message: errMsg,
      };
      recordDiagnostic(
        'storage:write-failed',
        `Falha ao gravar ${key}: ${errMsg}`,
        'error',
      );
      pushToast({
        kind: 'error',
        title: 'Não foi possível salvar no armazenamento local',
        message:
          'O armazenamento deste dispositivo parece cheio ou bloqueado. Exporte um backup em Ajustes para proteger seu progresso.',
        durationMs: 9000,
      });
      throw lsErr || idbErr;
    }
  }
}

async function idbDelete(key) {
  try {
    localStorage.removeItem(`${IDB_LS_FALLBACK_PREFIX}${key}`);
  } catch {}
  try {
    const db = await openIdb();
    await withIdbTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const r = tx.objectStore(IDB_STORE).delete(key);
        r.onsuccess = () => resolve(true);
        r.onerror = () => reject(r.error);
      }),
      'delete',
    );
  } catch {}
}

async function idbListAllKeys() {
  const keys = new Set();
  try {
    const db = await openIdb();
    const idbKeys = await withIdbTimeout(
      new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const r = tx.objectStore(IDB_STORE).getAllKeys();
        r.onsuccess = () => resolve(Array.isArray(r.result) ? r.result.map(String) : []);
        r.onerror = () => reject(r.error);
      }),
      'getAllKeys',
    );
    idbKeys.forEach((k) => keys.add(k));
  } catch {}
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const lk = localStorage.key(i);
      if (lk && lk.startsWith(IDB_LS_FALLBACK_PREFIX)) {
        keys.add(lk.slice(IDB_LS_FALLBACK_PREFIX.length));
      }
    }
  } catch {}
  return Array.from(keys);
}

/** Estado inicial limpo de uma conta nova. */
function buildSeedState() {
  return {
    profile: {
      id: 1,
      name: 'Estudante',
      study_goal: 'Aprender com clareza e constância',
      daily_minutes: 10,
      daily_xp_goal: 60,
      daily_card_limit: 0,
      auto_pace_workload: true,
      xp_total: 0,
      xp_today: 0,
      streak_days: 0,
      last_study_date: '',
      hearts: 5,
      relaxed_mode: true,
      onboarding_completed: false,
      auto_grade_enabled: true,
      teach_before_test: true,
      cognitive_progression: true,
      streak_v3_fixed: true,
    },
    decks: [],
    cards: [],
    revlog: [],
    materials: [],
    materialFolders: [],
    folderMeta: {},
    examPlans: {},
    vacation: { active: false },
    trash: { decks: [], cards: [], materials: [] },
    workloadHistory: null,
    nextDeckId: 1,
    nextCardId: 1,
    nextMaterialId: 1,
  };
}

function stateHasMeaningfulData(st) {
  if (!st || typeof st !== 'object') return false;
  return (
    (Array.isArray(st.decks) && st.decks.length > 0) ||
    (Array.isArray(st.cards) && st.cards.length > 0) ||
    (Array.isArray(st.materials) && st.materials.length > 0) ||
    (Array.isArray(st.revlog) && st.revlog.length > 0) ||
    Number(st.profile?.xp_total || 0) > 0 ||
    Boolean(st.profile?.onboarding_completed) ||
    (st.profile?.name && st.profile.name !== 'Estudante')
  );
}

/** Mescla de forma segura dois estados locais para nunca perder baralhos ou revisões. */
export function mergeLocalAccountStates(target, source) {
  return mergeAccountStatesBidirectional(target, source);
}

/**
 * Consolida automaticamente contas duplicadas do mesmo e-mail (ex.: conta Google +
 * conta E-mail/Senha criadas com o mesmo endereço, além de rascunhos locais) em
 * um único cofre canônico (`main_state:email:<email>`), removendo as duplicatas.
 */
async function unifyAndRestoreAccountStorageImpl(uid, email = '') {
  const normEmail = normalizeAccountEmail(email);
  const canonicalId = getCanonicalAccountId(uid, normEmail);
  const targetKey = `${IDB_MAIN_KEY}:${canonicalId}`;

  const uidMap = (await idbGet(IDB_KNOWN_EMAIL_MAP_KEY)) || {};
  if (uid && normEmail) {
    uidMap[uid] = normEmail;
    await idbSet(IDB_KNOWN_EMAIL_MAP_KEY, uidMap);
  }

  let unifiedState = await idbGet(targetKey);
  let changed = false;

  const isNamedEmailAccount = Boolean(normEmail && normEmail.includes('@'));
  const allKeys = await idbListAllKeys();
  const keysToAbsorbAndClean = [];

  for (const k of allKeys) {
    if (k === targetKey || k === IDB_OWNER_KEY || k === IDB_KNOWN_EMAIL_MAP_KEY) continue;
    if (k === IDB_MAIN_KEY) {
      keysToAbsorbAndClean.push(k);
      continue;
    }
    if (!k.startsWith(`${IDB_MAIN_KEY}:`)) continue;

    const suffix = k.slice(`${IDB_MAIN_KEY}:`.length);
    // Nunca absorve dados que pertencem a outro e-mail ou a outro UID diferente!
    if (suffix.startsWith('email:')) {
      if (isNamedEmailAccount && suffix === `email:${normEmail}`) {
        keysToAbsorbAndClean.push(k);
      }
      continue;
    }
    const mappedEmail = uidMap[suffix];
    if (mappedEmail && normEmail && mappedEmail !== normEmail) {
      continue;
    }
    // Absorve apenas:
    //   1) Chaves legadas com o exato mesmo UID atual
    //   2) Outros UIDs comprovadamente vinculados ao MESMO e-mail autenticado (ex.: Google + E-mail/Senha)
    //   3) Rascunho anônimo (`local-device`) na primeira migração para uma conta autenticada (limpando-o em seguida para não vazar em aparelhos compartilhados)
    if (
      (uid && suffix === uid) ||
      (isNamedEmailAccount && mappedEmail && mappedEmail === normEmail) ||
      (isNamedEmailAccount && suffix === 'local-device')
    ) {
      keysToAbsorbAndClean.push(k);
    }
  }

  for (const oldKey of keysToAbsorbAndClean) {
    const oldState = await idbGet(oldKey);
    if (stateHasMeaningfulData(oldState)) {
      unifiedState = unifiedState
        ? mergeLocalAccountStates(unifiedState, oldState)
        : JSON.parse(JSON.stringify(oldState));
      changed = true;
    }
    await idbDelete(oldKey);
  }

  // Também verifica migração antiga do localStorage caso exista (com quarentena se corrompido)
  try {
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      try {
        const parsed = JSON.parse(legacyRaw);
        if (stateHasMeaningfulData(parsed)) {
          unifiedState = unifiedState ? mergeLocalAccountStates(unifiedState, parsed) : parsed;
          changed = true;
        }
      } catch (parseErr) {
        quarantineCorruptRawString('legacy_portable_db_v1', legacyRaw, parseErr);
      }
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    }
  } catch {}

  if (changed && unifiedState) {
    await idbSet(targetKey, unifiedState);
    if (userKey === targetKey) {
      memoryCache = unifiedState;
    }
  }

  return { canonicalId, targetKey, unified: changed };
}

const unifyInFlight = new Map();

/**
 * No login, a mesma unificação é pedida por `persistAfterLogin`,
 * `onAuthStateChanged` e `setStorageUser` quase ao mesmo tempo. Chamadas
 * concorrentes para a mesma conta compartilham uma única execução.
 */
export async function unifyAndRestoreAccountStorage(uid, email = '') {
  const key = getCanonicalAccountId(uid, email);
  const pending = unifyInFlight.get(key);
  if (pending) return pending;
  const job = unifyAndRestoreAccountStorageImpl(uid, email).finally(() => {
    if (unifyInFlight.get(key) === job) unifyInFlight.delete(key);
  });
  unifyInFlight.set(key, job);
  return job;
}

/** Limpa completamente todos os cofres locais de contas neste aparelho (usado se o usuário pedir reset total). */
export async function wipeAllLocalAccountsStorage() {
  const allKeys = await idbListAllKeys();
  for (const k of allKeys) {
    await idbDelete(k);
  }
  try {
    localStorage.removeItem(LEGACY_STORAGE_KEY);
    const toRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const lk = localStorage.key(i);
      if (lk && lk.startsWith(IDB_LS_FALLBACK_PREFIX)) {
        toRemove.push(lk);
      }
    }
    toRemove.forEach((lk) => localStorage.removeItem(lk));
  } catch {}
  memoryCache = null;
}

/**
 * Define a conta ativa (sempre unificada pelo e-mail normalizado quando disponível).
 */
async function setStorageUser(uid, email = '') {
  const { canonicalId, targetKey } = await unifyAndRestoreAccountStorage(uid, email);
  currentCanonicalId = canonicalId;
  userKey = targetKey;
  memoryCache = null;

  const owner = await idbGet(IDB_OWNER_KEY);
  if (!owner) {
    await idbSet(IDB_OWNER_KEY, canonicalId);
  }
}

export function getActiveCanonicalAccountId() {
  return currentCanonicalId;
}

/**
 * Aplica migrações determinísticas e idempotentes de esquema (`v1..v3 -> v4`).
 */
export function migrateStateSchema(state, nowMs = Date.now()) {
  if (!state || typeof state !== 'object') return ensureStableSyncIds(buildSeedState(), nowMs);

  let mutated = false;
  const prevVersion = Number(state.schemaVersion || 1);

  ensureStableSyncIds(state, nowMs);
  quarantineOrphanCards(state);

  if (!state.trash || typeof state.trash !== 'object') {
    state.trash = { decks: [], cards: [], materials: [] };
    mutated = true;
  }
  if (!Array.isArray(state.trash.decks)) state.trash.decks = [];
  if (!Array.isArray(state.trash.cards)) state.trash.cards = [];
  if (!Array.isArray(state.trash.materials)) state.trash.materials = [];

  if (state.profile && !state.profile.streak_v3_fixed) {
    const fixed = reconcileStreakFromRevlog(state.profile, state.revlog || [], nowMs);
    Object.assign(state.profile, fixed, { streak_v3_fixed: true });
    mutated = true;
  }

  if (prevVersion < CURRENT_SCHEMA_VERSION) {
    state.schemaVersion = CURRENT_SCHEMA_VERSION;
    mutated = true;
  }

  return { state, mutated };
}

function runWithCrossTabLock(fn) {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    return navigator.locks.request(`farolingo_write_${userKey || 'global'}`, fn);
  }
  return fn();
}

async function loadStateAsync() {
  if (memoryCache) return memoryCache;
  if (!userKey) throw new Error('Nenhum usuário conectado.');

  const fromIdb = await idbGet(userKey);
  if (fromIdb && Array.isArray(fromIdb.decks)) {
    const { state: migrated, mutated } = migrateStateSchema(fromIdb);
    memoryCache = migrated;
    if (mutated) {
      await idbSet(userKey, migrated).catch(() => {});
    }
    return memoryCache;
  }

  const seeded = migrateStateSchema(buildSeedState()).state;
  memoryCache = seeded;
  await idbSet(userKey, memoryCache).catch(() => {});
  return memoryCache;
}

async function saveStateAsync(state, options = {}) {
  if (!options.skipIntegrityCheck) {
    const integrityErrors = validateStateIntegrity(state);
    if (integrityErrors.length > 0) {
      const err = new Error(`Integridade referencial inválida: ${integrityErrors[0]}`);
      err.code = 'STATE_INTEGRITY_ERROR';
      err.details = integrityErrors;
      throw err;
    }
  }
  migrateStateSchema(state);
  if (!options.fromRemoteSync) {
    state.lastModifiedMs = Date.now();
  }
  memoryCache = state;
  const targetKeyAtCall = userKey;

  // Serializa gravações na aba + coordena via Web Locks API entre abas
  const writeJob = writeQueuePromise.then(() =>
    runWithCrossTabLock(async () => {
      if (!targetKeyAtCall) return;
      await idbSet(targetKeyAtCall, state);
      try {
        storageBroadcastChannel?.postMessage({
          tabId: TAB_INSTANCE_ID,
          userKey: targetKeyAtCall,
          lastModifiedMs: state.lastModifiedMs || Date.now(),
        });
      } catch {}
    }),
  );
  writeQueuePromise = writeJob.catch(() => {});
  await writeJob;

  if (
    !options.fromRemoteSync &&
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function'
  ) {
    window.dispatchEvent(new CustomEvent(LOCAL_MUTATED_EVENT));
  }
}

/**
 * Cria um ponto de restauração instantâneo (máx. 3 snapshots por conta) antes de importações/resets.
 */
export async function createSafetySnapshot(reason = 'Antes de importação') {
  if (!userKey) return null;
  const current = await loadStateAsync();
  const snapId = `${IDB_SNAPSHOT_PREFIX}${currentCanonicalId || 'local'}:${Date.now()}`;
  const snapshotRecord = {
    id: snapId,
    canonicalId: currentCanonicalId || 'local',
    reason: String(reason || 'Ponto de segurança'),
    createdAtMs: Date.now(),
    summary: {
      decks: (current.decks || []).length,
      cards: (current.cards || []).length,
      materials: (current.materials || []).length,
      revlog: (current.revlog || []).length,
    },
    state: JSON.parse(JSON.stringify(current)),
  };
  await idbSet(snapId, snapshotRecord);

  // Mantém apenas os 3 snapshots mais recentes desta conta
  const prefix = `${IDB_SNAPSHOT_PREFIX}${currentCanonicalId || 'local'}:`;
  const allKeys = (await idbListAllKeys()).filter((k) => k.startsWith(prefix)).sort();
  while (allKeys.length > 3) {
    const oldest = allKeys.shift();
    if (oldest) await idbDelete(oldest);
  }
  return {
    id: snapId,
    reason: snapshotRecord.reason,
    createdAtMs: snapshotRecord.createdAtMs,
    summary: snapshotRecord.summary,
  };
}

export async function listSafetySnapshots() {
  const prefix = `${IDB_SNAPSHOT_PREFIX}${currentCanonicalId || 'local'}:`;
  const keys = (await idbListAllKeys()).filter((k) => k.startsWith(prefix)).sort().reverse();
  const items = [];
  for (const k of keys) {
    const rec = await idbGet(k);
    if (rec && rec.id) {
      items.push({
        id: rec.id,
        reason: rec.reason,
        createdAtMs: rec.createdAtMs,
        summary: rec.summary,
      });
    }
  }
  return items;
}

export async function restoreSafetySnapshot(snapshotId) {
  const prefix = `${IDB_SNAPSHOT_PREFIX}${currentCanonicalId || 'local'}:`;
  if (!snapshotId || !String(snapshotId).startsWith(prefix)) {
    throw new Error('Ponto de restauração não encontrado para esta conta.');
  }
  const rec = await idbGet(snapshotId);
  if (!rec || !rec.state) {
    throw new Error('Ponto de restauração inválido ou expirado.');
  }
  const restored = migrateStateSchema(JSON.parse(JSON.stringify(rec.state))).state;
  restored.lastModifiedMs = Date.now();
  await saveStateAsync(restored);
  return restored;
}

function shuffleList(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function normalizeCardStateValue(rawState, reps = 0) {
  if (rawState === 'new' || rawState === 'learning' || rawState === 'relearning' || rawState === 'review') {
    return rawState;
  }
  const n = Number(rawState);
  if (rawState === 0 || (!rawState && Number(reps || 0) === 0)) return 'new';
  if (n === 1) return 'learning';
  if (n === 2) return 'review';
  if (n === 3) return 'relearning';
  return Number(reps || 0) > 0 ? 'review' : 'new';
}

function hydrateLocalCard(
  c,
  nowMs = Date.now(),
  desiredRetention = undefined,
  options = undefined,
) {
  const normState = normalizeCardStateValue(c?.state, c?.reps);
  const normalizedInput = c?.state === normState ? c : { ...c, state: normState };
  const r = calculateRetrievability(normalizedInput, nowMs);
  const scheduledNewMs = Number(c.scheduled_new_ms || 0);
  const buriedToday = isCardBuriedToday(normalizedInput, nowMs);
  const isAvailableToday =
    !c.suspended &&
    !buriedToday &&
    (normState === 'new' ? scheduledNewMs <= nowMs : Number(c.due_ms || 0) <= nowMs);

  const previews = options?.skipIntervalPreview
    ? null
    : previewCardIntervals(normalizedInput, nowMs, desiredRetention);

  return normalizeHydratedCardFields({
    ...normalizedInput,
    state: normState,
    scheduled_new_ms: scheduledNewMs,
    variants: Array.isArray(c.variants) ? c.variants : [],
    mindmap: c.mindmap || null,
    molecule_3d: c.molecule_3d || null,
    suspended: Boolean(c.suspended),
    buried_today: buriedToday,
    isBuriedToday: buriedToday,
    retrievability: Number((r * 100).toFixed(1)),
    isDue: isAvailableToday,
    intervalPreview: previews,
    ratingPreviews: previews,
  });
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

registerOnAG({
  createSafetySnapshot,
  getCanonicalAccountId,
  getStorageHealthStatus,
  hydrateLocalCard,
  jsonResponse,
  listSafetySnapshots,
  loadStateAsync,
  migrateStateSchema,
  normalizeAccountEmail,
  restoreSafetySnapshot,
  saveStateAsync,
  setStorageUser,
  shuffleList,
  unifyAndRestoreAccountStorage,
  wipeAllLocalAccountsStorage,
});

export {
  hydrateLocalCard,
  jsonResponse,
  loadStateAsync,
  saveStateAsync,
  setStorageUser,
  shuffleList,
};
