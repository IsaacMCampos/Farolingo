import { mergeAccountStatesBidirectional } from '../../core/state-merge.js';
import { addRoute } from '../router.js';
import { jsonResponse, saveStateAsync } from '../storage.js';

function safeParseJson(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function normalizeImportedSnapshot(payload = {}) {
  if (payload?.format === 'farolingo-backup-v1' && payload.state) {
    payload = payload.state;
  }
  const incDecks = Array.isArray(payload.decks) ? payload.decks : [];
  const incCards = (Array.isArray(payload.cards) ? payload.cards : []).map((c) => ({
    ...c,
    suspended: Boolean(c.suspended),
    distractors: Array.isArray(c.distractors)
      ? c.distractors
      : safeParseJson(c.distractors_json, []),
    word_bank:
      c.word_bank && typeof c.word_bank === 'object'
        ? c.word_bank
        : safeParseJson(c.word_bank_json, {}),
    tags: Array.isArray(c.tags) ? c.tags : safeParseJson(c.tags_json, []),
  }));
  return {
    ...payload,
    decks: incDecks,
    cards: incCards,
    revlog: Array.isArray(payload.revlog) ? payload.revlog : [],
    materials: Array.isArray(payload.materials) ? payload.materials : [],
    materialFolders: Array.isArray(payload.materialFolders) ? payload.materialFolders : [],
    examPlans: payload.examPlans && typeof payload.examPlans === 'object' ? payload.examPlans : {},
    folderMeta: payload.folderMeta && typeof payload.folderMeta === 'object' ? payload.folderMeta : {},
    vacation: payload.vacation && typeof payload.vacation === 'object' ? payload.vacation : undefined,
    trash:
      payload.trash && typeof payload.trash === 'object'
        ? payload.trash
        : { decks: [], cards: [], materials: [] },
  };
}

addRoute(
  ({ pathname, method }) => pathname === '/api/sync/export' && method === 'GET',
  async ({ nowMs, state }) => {
    return jsonResponse({
      format: 'farolingo-sync-v1',
      exportedAt: nowMs,
      profile: state.profile,
      decks: state.decks,
      cards: state.cards,
      revlog: state.revlog,
      materials: state.materials || [],
      materialFolders: state.materialFolders || [],
      materialFolderCreatedAt: state.materialFolderCreatedAt || {},
      deletedMaterialFolders: state.deletedMaterialFolders || {},
      examPlans: state.examPlans || {},
      deletedExamPlans: state.deletedExamPlans || {},
      folderMeta: state.folderMeta || {},
      vacation: state.vacation || { active: false },
      trash: state.trash || { decks: [], cards: [], materials: [] },
      restoredTrashLog: state.restoredTrashLog || {},
      purgedTrashLog: state.purgedTrashLog || {},
      deletedRevlogSigs: state.deletedRevlogSigs || {},
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/sync/import' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const rawPayload = body.snapshot || body || {};
    if (!rawPayload || typeof rawPayload !== 'object') {
      return jsonResponse({ error: 'Arquivo de backup inválido.' }, 400);
    }
    const mode = body.mode || 'merge';
    const normalized = normalizeImportedSnapshot(rawPayload);

    if (mode === 'replace') {
      state.decks = [];
      state.cards = [];
      state.revlog = [];
      state.materials = [];
      state.materialFolders = [];
      state.materialFolderCreatedAt = {};
      state.deletedMaterialFolders = {};
      state.examPlans = {};
      state.deletedExamPlans = {};
      state.folderMeta = {};
      state.trash = { decks: [], cards: [], materials: [] };
      state.restoredTrashLog = {};
      state.purgedTrashLog = {};
      state.deletedRevlogSigs = {};
      state.workloadHistory = null;
      state.nextDeckId = 1;
      state.nextCardId = 1;
      state.nextMaterialId = 1;
      if (normalized.profile && typeof normalized.profile === 'object') {
        state.profile = {
          ...state.profile,
          ...normalized.profile,
          updated_at_ms: Math.max(nowMs, Number(normalized.profile.updated_at_ms || 0)),
        };
      } else {
        state.profile = {
          ...state.profile,
          xp_total: 0,
          xp_today: 0,
          streak_days: 0,
          last_study_date: '',
          updated_at_ms: nowMs,
        };
      }
      if (normalized.vacation) {
        state.vacation = { ...normalized.vacation };
      } else {
        state.vacation = { active: false, updatedAtMs: nowMs };
      }
    }

    mergeAccountStatesBidirectional(state, normalized);

    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      syncedDecks: normalized.decks.length,
      syncedCards: normalized.cards.length,
      syncedMaterials: normalized.materials.length,
      syncedRevlog: normalized.revlog.length,
    });
  },
);
