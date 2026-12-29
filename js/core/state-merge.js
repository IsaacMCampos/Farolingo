/**
 * ============================================================================
 * FAROLINGO — Motor Determinístico de Mesclagem Bidirecional em Tempo Real
 * Arquivo: js/core/state-merge.js
 * ============================================================================
 *
 * Garante que QUALQUER alteração feita no Desktop (.exe / Web) ou no Celular (.apk)
 * seja refletida fielmente no outro aparelho sem duplicar itens e sem ressuscitar
 * itens apagados:
 *   - Criação, edição de texto, mudança de pasta (`::`) e exclusão de Baralhos
 *   - Criação, edição de pergunta/resposta/tags/suspensão, revisão FSRS e exclusão de Cartões
 *   - Criação, movimentação de pastas, fixação, edição e exclusão em "Meus Materiais"
 *   - Restaurações da Lixeira, Planos de Prova, Modo Férias e Preferências do Perfil
 */

import { registerOnAG } from '../env.js';

const CARD_CONTENT_FIELDS = [
  'title',
  'front',
  'back',
  'quiz_answer',
  'explanation',
  'mnemonic',
  'hint',
  'cloze_sentence',
  'cloze_target',
  'distractors',
  'word_bank',
  'match_left',
  'match_right',
  'tags',
  'card_type',
  'html_content',
  'css_content',
  'js_content',
  'image_url',
  'image_svg',
  'image_caption',
  'audio_text',
  'audio_lang',
  'audio_data_uri',
  'occlusion_data',
  'best_mode',
  'is_question',
  'variants',
  'mindmap',
  'molecule_3d',
  'suspended',
  'flag',
  'buried_until_day',
  'note_id',
  'note_type',
  'note_raw_cloze',
  'is_reversed_sibling',
  'card_ord',
  'cloze_ord',
];

const CARD_FSRS_FIELDS = [
  'taught',
  'state',
  'stability',
  'difficulty',
  'ease_factor',
  'interval_days',
  'due_ms',
  'scheduled_new_ms',
  'last_review_ms',
  'fsrs_updated_at_ms',
  'reps',
  'lapses',
  'leeched',
];

const TOMBSTONE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000; // 180 dias

function maxNextId(items, currentNext = 1) {
  let maxVal = Math.max(1, Number(currentNext || 1));
  if (Array.isArray(items)) {
    for (let i = 0; i < items.length; i++) {
      const candidate = Number(items[i]?.id || 0) + 1;
      if (candidate > maxVal) maxVal = candidate;
    }
  }
  return maxVal;
}

function pruneTimestampMap(mapObj, nowMs = Date.now(), maxEntries = 20000) {
  if (!mapObj || typeof mapObj !== 'object') return {};
  const entries = Object.entries(mapObj).filter(
    ([, ts]) => Number(ts || 0) > 0 && nowMs - Number(ts) <= TOMBSTONE_RETENTION_MS,
  );
  if (entries.length <= maxEntries) {
    return Object.fromEntries(entries);
  }
  entries.sort((a, b) => Number(b[1] || 0) - Number(a[1] || 0));
  return Object.fromEntries(entries.slice(0, maxEntries));
}

/**
 * Garante que todos os baralhos, cartões, materiais e revisões possuam identificadores
 * estáveis (`uid` / `rev_uid`) e carimbo de modificação (`updated_at_ms`).
 */
export function ensureStableSyncIds(state, fallbackNowMs = Date.now()) {
  if (!state || typeof state !== 'object') return state;
  if (!Array.isArray(state.decks)) state.decks = [];
  if (!Array.isArray(state.cards)) state.cards = [];
  if (!Array.isArray(state.revlog)) state.revlog = [];
  if (!Array.isArray(state.materials)) state.materials = [];
  if (!Array.isArray(state.materialFolders)) state.materialFolders = [];
  if (!state.folderMeta || typeof state.folderMeta !== 'object') state.folderMeta = {};
  if (!state.deletedMaterialFolders || typeof state.deletedMaterialFolders !== 'object') {
    state.deletedMaterialFolders = {};
  }
  if (!state.deletedExamPlans || typeof state.deletedExamPlans !== 'object') {
    state.deletedExamPlans = {};
  }
  if (!state.deletedRevlogSigs || typeof state.deletedRevlogSigs !== 'object') {
    state.deletedRevlogSigs = {};
  }
  if (!state.restoredTrashLog || typeof state.restoredTrashLog !== 'object') {
    state.restoredTrashLog = {};
  }
  if (!state.deletedRegistry || typeof state.deletedRegistry !== 'object') {
    state.deletedRegistry = { decks: {}, cards: {}, materials: {} };
  }
  if (!state.deletedRegistry.decks) state.deletedRegistry.decks = {};
  if (!state.deletedRegistry.cards) state.deletedRegistry.cards = {};
  if (!state.deletedRegistry.materials) state.deletedRegistry.materials = {};

  const deckUidById = {};
  for (const d of state.decks) {
    if (!d.slug) d.slug = `deck-${d.created_at || fallbackNowMs}-${d.id}`;
    if (!d.uid) d.uid = d.slug;
    if (!d.updated_at_ms) d.updated_at_ms = Number(d.created_at || 1);
    deckUidById[d.id] = d.uid;
  }

  const cardUidById = {};
  for (const c of state.cards) {
    if (!c.uid) {
      const dUid = deckUidById[c.deck_id] || `d${c.deck_id}`;
      const baseText = `${c.front || ''}::${c.back || ''}::${c.cloze_ord || 0}`.slice(0, 100);
      let hash = 2166136261;
      for (let i = 0; i < baseText.length; i++) {
        hash ^= baseText.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      c.uid = `${dUid}::card-${(hash >>> 0).toString(36)}-${c.id}`;
    }
    cardUidById[c.id] = c.uid;
    if (!c.updated_at_ms) {
      c.updated_at_ms = Number(c.last_review_ms || c.created_at_ms || 1);
    }
    if (c.state === 0 || (!c.state && Number(c.reps || 0) === 0)) {
      c.state = 'new';
    } else if (c.state === 1) {
      c.state = 'learning';
    } else if (c.state === 2) {
      c.state = 'review';
    } else if (c.state === 3) {
      c.state = 'relearning';
    }
  }

  for (const m of state.materials) {
    if (!m.uid) m.uid = `mat-${m.created_at_ms || fallbackNowMs}-${m.id}`;
    if (!m.updated_at_ms) m.updated_at_ms = Number(m.created_at_ms || 1);
  }

  for (let i = 0; i < state.revlog.length; i++) {
    const r = state.revlog[i];
    if (!r) continue;
    if (!r.card_uid && cardUidById[r.card_id]) {
      r.card_uid = cardUidById[r.card_id];
    }
    if (!r.rev_uid) {
      const cRef = r.card_uid || `cid-${r.card_id}`;
      r.rev_uid = `${cRef}:${Number(r.reviewed_at_ms || 0)}:${Number(r.rating || 0)}:${Number(r.elapsed_ms || 0)}`;
    }
  }

  // Sincroniza itens presentes na Lixeira com o registro compacto de tombstones (`deletedRegistry`),
  // impedindo ressurreição mesmo quando a Lixeira visual é limitada a 500 itens.
  if (state.trash) {
    for (const b of state.trash.decks || []) {
      const k = b?.deck?.uid || b?.deck?.slug;
      const delMs = Number(b?.deleted_at_ms || 0);
      if (k && delMs > Number(state.deletedRegistry.decks[k] || 0)) {
        state.deletedRegistry.decks[k] = delMs;
      }
    }
    for (const c of state.trash.cards || []) {
      const k = c?.uid;
      const delMs = Number(c?.deleted_at_ms || 0);
      if (k && delMs > Number(state.deletedRegistry.cards[k] || 0)) {
        state.deletedRegistry.cards[k] = delMs;
      }
    }
    for (const m of state.trash.materials || []) {
      const k = m?.uid;
      const delMs = Number(m?.deleted_at_ms || 0);
      if (k && delMs > Number(state.deletedRegistry.materials[k] || 0)) {
        state.deletedRegistry.materials[k] = delMs;
      }
    }
  }

  return state;
}

/**
 * Mescla `remote` dentro de `local` preservando edições mais recentes, mudanças de
 * nome/pasta, revisões FSRS e exclusões para a Lixeira em ambos os sentidos.
 */
export function mergeAccountStatesBidirectional(local, remote) {
  if (!remote || !Array.isArray(remote.decks)) return local;
  if (!local || !Array.isArray(local.decks)) {
    return ensureStableSyncIds(JSON.parse(JSON.stringify(remote)));
  }

  ensureStableSyncIds(local);
  ensureStableSyncIds(remote);

  // 1) Perfil e Preferências (vence o perfil editado mais recentemente + máximo de XP/ofensiva)
  const lp = local.profile || {};
  const rp = remote.profile || {};
  const remoteProfileNewer = Number(rp.updated_at_ms || 0) > Number(lp.updated_at_ms || 0);
  const remoteStudyDayNewer = String(rp.last_study_date || '') > String(lp.last_study_date || '');
  const baseProfile = remoteProfileNewer ? { ...lp, ...rp } : { ...rp, ...lp };

  const lpRealName = lp.name && lp.name !== 'Estudante' ? lp.name : '';
  const rpRealName = rp.name && rp.name !== 'Estudante' ? rp.name : '';
  const defaultGoal = 'Aprender com clareza e constância';
  const lpCustomGoal = lp.study_goal && lp.study_goal !== defaultGoal ? lp.study_goal : '';
  const rpCustomGoal = rp.study_goal && rp.study_goal !== defaultGoal ? rp.study_goal : '';

  const lpUndoTs = Number(lp.xp_undo_at_ms || 0);
  const rpUndoTs = Number(rp.xp_undo_at_ms || 0);
  const localUndoWins = lpUndoTs > 0 && lpUndoTs > Number(rp.updated_at_ms || 0);
  const remoteUndoWins = rpUndoTs > 0 && rpUndoTs > Number(lp.updated_at_ms || 0);

  local.profile = {
    ...baseProfile,
    name: remoteProfileNewer
      ? rpRealName || lpRealName || 'Estudante'
      : lpRealName || rpRealName || 'Estudante',
    study_goal: remoteProfileNewer
      ? rpCustomGoal || lpCustomGoal || rp.study_goal || lp.study_goal || defaultGoal
      : lpCustomGoal || rpCustomGoal || lp.study_goal || rp.study_goal || defaultGoal,
    xp_total: localUndoWins
      ? Number(lp.xp_total || 0)
      : remoteUndoWins
        ? Number(rp.xp_total || 0)
        : Math.max(Number(lp.xp_total || 0), Number(rp.xp_total || 0)),
    streak_days: localUndoWins
      ? Number(lp.streak_days || 0)
      : remoteUndoWins
        ? Number(rp.streak_days || 0)
        : Math.max(Number(lp.streak_days || 0), Number(rp.streak_days || 0)),
    last_study_date: localUndoWins
      ? String(lp.last_study_date || '')
      : remoteUndoWins
        ? String(rp.last_study_date || '')
        : remoteStudyDayNewer
          ? rp.last_study_date
          : lp.last_study_date || rp.last_study_date || '',
    xp_today: localUndoWins
      ? Number(lp.xp_today || 0)
      : remoteUndoWins
        ? Number(rp.xp_today || 0)
        : remoteStudyDayNewer
          ? Number(rp.xp_today || 0)
          : String(lp.last_study_date || '') === String(rp.last_study_date || '')
            ? Math.max(Number(lp.xp_today || 0), Number(rp.xp_today || 0))
            : Number(lp.xp_today || 0),
    xp_undo_at_ms: Math.max(lpUndoTs, rpUndoTs) || undefined,
    onboarding_completed: Boolean(lp.onboarding_completed || rp.onboarding_completed),
    updated_at_ms: Math.max(Number(lp.updated_at_ms || 0), Number(rp.updated_at_ms || 0)),
  };

  // 2) Registro de restaurações, expurgos definitivos e Lixeira unificada
  const restoredLog = {
    ...(local.restoredTrashLog || {}),
    ...(remote.restoredTrashLog || {}),
  };
  for (const k of Object.keys(restoredLog)) {
    restoredLog[k] = Math.max(
      Number(local.restoredTrashLog?.[k] || 0),
      Number(remote.restoredTrashLog?.[k] || 0),
    );
  }
  local.restoredTrashLog = restoredLog;

  const purgedLog = {
    ...(local.purgedTrashLog || {}),
    ...(remote.purgedTrashLog || {}),
  };
  for (const k of Object.keys(purgedLog)) {
    purgedLog[k] = Math.max(
      Number(local.purgedTrashLog?.[k] || 0),
      Number(remote.purgedTrashLog?.[k] || 0),
    );
  }
  local.purgedTrashLog = purgedLog;

  const lDelReg = local.deletedRegistry || { decks: {}, cards: {}, materials: {} };
  const rDelReg = remote.deletedRegistry || { decks: {}, cards: {}, materials: {} };
  const mergedDeletedDecks = { ...(lDelReg.decks || {}), ...(rDelReg.decks || {}) };
  for (const k of Object.keys(mergedDeletedDecks)) {
    mergedDeletedDecks[k] = Math.max(Number(lDelReg.decks?.[k] || 0), Number(rDelReg.decks?.[k] || 0));
  }
  const mergedDeletedCards = { ...(lDelReg.cards || {}), ...(rDelReg.cards || {}) };
  for (const k of Object.keys(mergedDeletedCards)) {
    mergedDeletedCards[k] = Math.max(Number(lDelReg.cards?.[k] || 0), Number(rDelReg.cards?.[k] || 0));
  }
  const mergedDeletedMaterials = { ...(lDelReg.materials || {}), ...(rDelReg.materials || {}) };
  for (const k of Object.keys(mergedDeletedMaterials)) {
    mergedDeletedMaterials[k] = Math.max(
      Number(lDelReg.materials?.[k] || 0),
      Number(rDelReg.materials?.[k] || 0),
    );
  }

  const lTrash = local.trash || { decks: [], cards: [], materials: [] };
  const rTrash = remote.trash || { decks: [], cards: [], materials: [] };
  const effectiveTrashEmptiedMs = Math.max(
    Number(local.trashEmptiedAtMs || 0),
    Number(remote.trashEmptiedAtMs || 0),
  );
  if (effectiveTrashEmptiedMs > 0) {
    local.trashEmptiedAtMs = effectiveTrashEmptiedMs;
  }

  const mergedDeckTrashMap = new Map();
  for (const b of [...(lTrash.decks || []), ...(rTrash.decks || [])]) {
    if (!b?.deck) continue;
    const key = b.deck.uid || b.deck.slug || b.trash_id || b.deck.title;
    const delMs = Number(b.deleted_at_ms || 0);
    if (key && delMs > Number(mergedDeletedDecks[key] || 0)) {
      mergedDeletedDecks[key] = delMs;
    }
    if (effectiveTrashEmptiedMs > 0 && delMs <= effectiveTrashEmptiedMs) continue;
    const purgeMs = Math.max(
      Number(purgedLog[`deck:${key}`] || 0),
      b.deck.slug ? Number(purgedLog[`deck:${b.deck.slug}`] || 0) : 0,
      b.trash_id ? Number(purgedLog[`deck:${b.trash_id}`] || 0) : 0,
      b.deck.title ? Number(purgedLog[`deck:${b.deck.title}`] || 0) : 0,
    );
    if (purgeMs >= delMs && purgeMs > 0) continue;
    if (Number(restoredLog[`deck:${key}`] || 0) > delMs) continue;
    const prev = mergedDeckTrashMap.get(key);
    if (!prev || delMs > Number(prev.deleted_at_ms || 0)) {
      mergedDeckTrashMap.set(key, b);
    }
  }

  const mergedCardTrashMap = new Map();
  for (const c of [...(lTrash.cards || []), ...(rTrash.cards || [])]) {
    if (!c) continue;
    const key = c.uid || `${c.original_deck_title || ''}::${c.front || ''}`;
    const sigKey = `${c.original_deck_title || ''}::${c.front || ''}`;
    const delMs = Number(c.deleted_at_ms || 0);
    if (key && delMs > Number(mergedDeletedCards[key] || 0)) {
      mergedDeletedCards[key] = delMs;
    }
    if (effectiveTrashEmptiedMs > 0 && delMs <= effectiveTrashEmptiedMs) continue;
    const purgeMs = Math.max(
      Number(purgedLog[`card:${key}`] || 0),
      Number(purgedLog[`card:${sigKey}`] || 0),
      c.trash_card_id ? Number(purgedLog[`card:${c.trash_card_id}`] || 0) : 0,
    );
    if (purgeMs >= delMs && purgeMs > 0) continue;
    if (Number(restoredLog[`card:${key}`] || 0) > delMs) continue;
    const prev = mergedCardTrashMap.get(key);
    if (!prev || delMs > Number(prev.deleted_at_ms || 0)) {
      mergedCardTrashMap.set(key, c);
    }
  }

  const mergedMatTrashMap = new Map();
  for (const m of [...(lTrash.materials || []), ...(rTrash.materials || [])]) {
    if (!m) continue;
    const key = m.uid || `${m.folder || ''}::${m.title || ''}`;
    const sigKey = `${m.folder || ''}::${m.title || ''}`;
    const delMs = Number(m.deleted_at_ms || 0);
    if (key && delMs > Number(mergedDeletedMaterials[key] || 0)) {
      mergedDeletedMaterials[key] = delMs;
    }
    if (effectiveTrashEmptiedMs > 0 && delMs <= effectiveTrashEmptiedMs) continue;
    const purgeMs = Math.max(
      Number(purgedLog[`mat:${key}`] || 0),
      Number(purgedLog[`mat:${sigKey}`] || 0),
      m.trash_material_id ? Number(purgedLog[`mat:${m.trash_material_id}`] || 0) : 0,
    );
    if (purgeMs >= delMs && purgeMs > 0) continue;
    if (Number(restoredLog[`mat:${key}`] || 0) > delMs) continue;
    const prev = mergedMatTrashMap.get(key);
    if (!prev || delMs > Number(prev.deleted_at_ms || 0)) {
      mergedMatTrashMap.set(key, m);
    }
  }

  const mergeNowMs = Date.now();
  local.deletedRegistry = {
    decks: pruneTimestampMap(mergedDeletedDecks, mergeNowMs, 5000),
    cards: pruneTimestampMap(mergedDeletedCards, mergeNowMs, 50000),
    materials: pruneTimestampMap(mergedDeletedMaterials, mergeNowMs, 5000),
  };

  local.trash = {
    decks: Array.from(mergedDeckTrashMap.values())
      .sort((a, b) => Number(b.deleted_at_ms || 0) - Number(a.deleted_at_ms || 0))
      .slice(0, 150),
    cards: Array.from(mergedCardTrashMap.values())
      .sort((a, b) => Number(b.deleted_at_ms || 0) - Number(a.deleted_at_ms || 0))
      .slice(0, 500),
    materials: Array.from(mergedMatTrashMap.values())
      .sort((a, b) => Number(b.deleted_at_ms || 0) - Number(a.deleted_at_ms || 0))
      .slice(0, 150),
  };

  // Helper: verifica se um baralho foi apagado/expurgado mais recentemente do que sua última edição
  function isDeckTrashed(deck) {
    const key = deck.uid || deck.slug || deck.title;
    const deckTs = Number(deck.updated_at_ms || deck.created_at || 0);
    const purgeMs = Math.max(
      Number(purgedLog[`deck:${key}`] || 0),
      deck.slug ? Number(purgedLog[`deck:${deck.slug}`] || 0) : 0,
      !deck.uid && deck.title ? Number(purgedLog[`deck:${deck.title}`] || 0) : 0,
    );
    const restMs = Number(restoredLog[`deck:${key}`] || 0);
    if (purgeMs > 0 && purgeMs >= deckTs && purgeMs >= restMs) {
      return true;
    }
    const regDelMs = Math.max(
      Number(local.deletedRegistry.decks[key] || 0),
      deck.slug ? Number(local.deletedRegistry.decks[deck.slug] || 0) : 0,
    );
    if (regDelMs > 0 && regDelMs >= deckTs && regDelMs > restMs) {
      return true;
    }
    const trashed =
      mergedDeckTrashMap.get(key) ||
      Array.from(mergedDeckTrashMap.values()).find(
        (b) =>
          (deck.slug && b.deck?.slug === deck.slug) ||
          (b.deck?.title === deck.title && !deck.uid),
      );
    if (!trashed) return false;
    return Number(trashed.deleted_at_ms || 0) >= deckTs && Number(trashed.deleted_at_ms || 0) > restMs;
  }

  // Remove baralhos locais que foram excluídos no outro aparelho
  const removedLocalDeckIds = new Set();
  local.decks = local.decks.filter((d) => {
    if (isDeckTrashed(d)) {
      removedLocalDeckIds.add(d.id);
      return false;
    }
    return true;
  });
  if (removedLocalDeckIds.size > 0) {
    local.cards = local.cards.filter((c) => !removedLocalDeckIds.has(c.deck_id));
  }

  local.nextDeckId = maxNextId(local.decks, local.nextDeckId);

  // 3) Baralhos (suporta renomear baralho, mover para pasta/subpasta e atualizar ícone/modo prova)
  const remoteDeckIdToLocalId = {};
  for (const rd of remote.decks || []) {
    if (isDeckTrashed(rd)) continue;
    const found =
      local.decks.find((ld) => (rd.uid && ld.uid === rd.uid) || (rd.slug && ld.slug === rd.slug)) ||
      local.decks.find((ld) => ld.title === rd.title);

    if (found) {
      remoteDeckIdToLocalId[rd.id] = found.id;
      found.uid = found.uid || rd.uid || found.slug;
      found.crowns = Math.max(Number(found.crowns || 0), Number(rd.crowns || 0));
      if (Number(rd.updated_at_ms || 0) > Number(found.updated_at_ms || 0)) {
        found.title = rd.title;
        found.description = rd.description ?? found.description;
        found.category = rd.category ?? found.category;
        found.icon = rd.icon ?? found.icon;
        found.icon_fit = rd.icon_fit ?? found.icon_fit;
        found.color = rd.color ?? found.color;
        found.exam_mode = Boolean(rd.exam_mode);
        found.updated_at_ms = rd.updated_at_ms;
      }
    } else {
      const newId = local.nextDeckId++;
      remoteDeckIdToLocalId[rd.id] = newId;
      local.decks.push({ ...rd, id: newId });
    }
  }

  // 4) Cartões (suporta editar frente/verso/tags/suspensão, progresso FSRS e exclusão)
  function isCardTrashed(card, deckTitle = '') {
    const cardTs = Number(card.updated_at_ms || 0);
    const sigKey = `${deckTitle}::${card.front || ''}`;
    const purgeMs = Math.max(
      card.uid ? Number(purgedLog[`card:${card.uid}`] || 0) : 0,
      !card.uid ? Number(purgedLog[`card:${sigKey}`] || 0) : 0,
    );
    const restMs = Math.max(
      card.uid ? Number(restoredLog[`card:${card.uid}`] || 0) : 0,
      Number(restoredLog[`card:${sigKey}`] || 0),
    );
    if (purgeMs > 0 && purgeMs >= cardTs && purgeMs >= restMs) {
      return true;
    }
    const regDelMs = card.uid ? Number(local.deletedRegistry.cards[card.uid] || 0) : 0;
    if (regDelMs > 0 && regDelMs >= cardTs && regDelMs > restMs) {
      return true;
    }
    const byUid = card.uid ? mergedCardTrashMap.get(card.uid) : null;
    const bySig = !card.uid ? mergedCardTrashMap.get(sigKey) : null;
    const trashed = byUid || bySig;
    if (!trashed) return false;
    return Number(trashed.deleted_at_ms || 0) >= cardTs && Number(trashed.deleted_at_ms || 0) > restMs;
  }

  const localDeckTitleById = Object.fromEntries(local.decks.map((d) => [d.id, d.title]));
  local.cards = local.cards.filter((c) => !isCardTrashed(c, localDeckTitleById[c.deck_id] || ''));

  local.nextCardId = maxNextId(local.cards, local.nextCardId);

  // Índice O(1) por `uid` para evitar O(N^2) em baralhos grandes e nunca colapsar cartões com UIDs distintos
  const localCardByUid = new Map();
  const localCardById = new Map();
  for (const lc of local.cards) {
    if (lc.uid) localCardByUid.set(lc.uid, lc);
    localCardById.set(lc.id, lc);
  }

  const remoteCardIdToLocalId = {};
  for (const rc of remote.cards || []) {
    const mappedDeckId = remoteDeckIdToLocalId[rc.deck_id];
    if (!mappedDeckId) continue;
    const dTitle = localDeckTitleById[mappedDeckId] || '';
    if (isCardTrashed(rc, dTitle)) continue;

    // Se ambos possuem `uid`, compara EXCLUSIVAMENTE por `uid` (evita colapsar irmãos Cloze ou frentes iguais)
    const found = rc.uid
      ? localCardByUid.get(rc.uid) ||
        local.cards.find(
          (lc) =>
            !lc.uid &&
            lc.deck_id === mappedDeckId &&
            lc.front === rc.front &&
            (lc.back || '') === (rc.back || ''),
        )
      : local.cards.find(
          (lc) =>
            lc.deck_id === mappedDeckId &&
            lc.front === rc.front &&
            (lc.back || '') === (rc.back || ''),
        );

    if (found) {
      remoteCardIdToLocalId[rc.id] = found.id;
      if (!found.uid && rc.uid) {
        found.uid = rc.uid;
        localCardByUid.set(found.uid, found);
      }

      // Edição de conteúdo / mudança de baralho vence pelo `updated_at_ms` mais recente
      if (Number(rc.updated_at_ms || 0) > Number(found.updated_at_ms || 0)) {
        found.deck_id = mappedDeckId;
        for (const k of CARD_CONTENT_FIELDS) {
          if (rc[k] !== undefined) found[k] = rc[k];
        }
        found.updated_at_ms = rc.updated_at_ms;
      }

      // Agendamento FSRS vence pela revisão/reagendamento/desfazer (`fsrs_updated_at_ms`) mais recente
      const rcFsrsTs = Number(rc.fsrs_updated_at_ms || rc.last_review_ms || 0);
      const lcFsrsTs = Number(found.fsrs_updated_at_ms || found.last_review_ms || 0);
      const rcSchedTs = Math.max(rcFsrsTs, Number(rc.updated_at_ms || 0));
      const lcSchedTs = Math.max(lcFsrsTs, Number(found.updated_at_ms || 0));
      if (
        rcFsrsTs > lcFsrsTs ||
        (rcFsrsTs === lcFsrsTs &&
          Number(rc.reps || 0) === Number(found.reps || 0) &&
          rcSchedTs > lcSchedTs)
      ) {
        for (const k of CARD_FSRS_FIELDS) {
          if (rc[k] !== undefined) found[k] = rc[k];
        }
      }
    } else {
      const newCardId = local.nextCardId++;
      remoteCardIdToLocalId[rc.id] = newCardId;
      const inserted = { ...rc, id: newCardId, deck_id: mappedDeckId };
      local.cards.push(inserted);
      if (inserted.uid) localCardByUid.set(inserted.uid, inserted);
      localCardById.set(inserted.id, inserted);
    }
  }

  // 5) Materiais (HTMLs, PDFs, anotações e imagens) e Pastas
  function isMaterialTrashed(mat) {
    const matTs = Number(mat.updated_at_ms || 0);
    const sigKey = `${mat.folder || ''}::${mat.title || ''}`;
    const purgeMs = Math.max(
      mat.uid ? Number(purgedLog[`mat:${mat.uid}`] || 0) : 0,
      !mat.uid ? Number(purgedLog[`mat:${sigKey}`] || 0) : 0,
    );
    const restMs = Math.max(
      mat.uid ? Number(restoredLog[`mat:${mat.uid}`] || 0) : 0,
      Number(restoredLog[`mat:${sigKey}`] || 0),
    );
    if (purgeMs > 0 && purgeMs >= matTs && purgeMs >= restMs) {
      return true;
    }
    const regDelMs = mat.uid ? Number(local.deletedRegistry.materials[mat.uid] || 0) : 0;
    if (regDelMs > 0 && regDelMs >= matTs && regDelMs > restMs) {
      return true;
    }
    const trashed =
      (mat.uid ? mergedMatTrashMap.get(mat.uid) : null) ||
      (!mat.uid ? mergedMatTrashMap.get(sigKey) : null);
    if (!trashed) return false;
    return Number(trashed.deleted_at_ms || 0) >= matTs && Number(trashed.deleted_at_ms || 0) > restMs;
  }

  local.materials = (local.materials || []).filter((m) => !isMaterialTrashed(m));
  local.nextMaterialId = maxNextId(local.materials, local.nextMaterialId);

  for (const rm of remote.materials || []) {
    if (isMaterialTrashed(rm)) continue;
    const foundMat =
      (rm.uid ? local.materials.find((lm) => lm.uid === rm.uid) : null) ||
      local.materials.find(
        (lm) =>
          lm.title === rm.title &&
          (lm.folder || '') === (rm.folder || '') &&
          lm.kind === rm.kind,
      );

    if (foundMat) {
      foundMat.uid = foundMat.uid || rm.uid;
      if (Number(rm.updated_at_ms || 0) > Number(foundMat.updated_at_ms || 0)) {
        const preservedBase64 =
          rm.omittedLargeBinary && foundMat.dataBase64 ? foundMat.dataBase64 : rm.dataBase64;
        Object.assign(foundMat, {
          ...rm,
          id: foundMat.id,
          dataBase64: preservedBase64 || '',
        });
        delete foundMat.omittedLargeBinary;
      } else if (!foundMat.dataBase64 && rm.dataBase64) {
        foundMat.dataBase64 = rm.dataBase64;
        delete foundMat.omittedLargeBinary;
      }
    } else {
      local.materials.push({ ...rm, id: local.nextMaterialId++ });
    }
  }

  const deletedFolders = {
    ...(local.deletedMaterialFolders || {}),
    ...(remote.deletedMaterialFolders || {}),
  };
  for (const k of Object.keys(deletedFolders)) {
    deletedFolders[k] = Math.max(
      Number(local.deletedMaterialFolders?.[k] || 0),
      Number(remote.deletedMaterialFolders?.[k] || 0),
    );
  }
  local.deletedMaterialFolders = deletedFolders;

  const createdFolders = {
    ...(local.materialFolderCreatedAt || {}),
    ...(remote.materialFolderCreatedAt || {}),
  };
  for (const k of Object.keys(createdFolders)) {
    createdFolders[k] = Math.max(
      Number(local.materialFolderCreatedAt?.[k] || 0),
      Number(remote.materialFolderCreatedAt?.[k] || 0),
    );
  }
  for (const m of local.materials) {
    if (m.folder) {
      createdFolders[m.folder] = Math.max(
        Number(createdFolders[m.folder] || 0),
        Number(m.updated_at_ms || m.created_at_ms || 1),
      );
    }
  }
  local.materialFolderCreatedAt = createdFolders;

  const allMatFolders = new Set([
    ...(local.materialFolders || []),
    ...(remote.materialFolders || []),
    ...local.materials.map((m) => m.folder).filter(Boolean),
  ]);
  local.materialFolders = Array.from(allMatFolders).filter((f) => {
    const delTs = Number(deletedFolders[f] || 0);
    if (!delTs) return true;
    return Number(createdFolders[f] || 0) > delTs;
  });

  // 6) Histórico de revisões (`revlog` com `rev_uid` + `card_uid` estáveis), Planos de Prova e Modo Férias
  const deletedRevlogSigs = {
    ...(local.deletedRevlogSigs || {}),
    ...(remote.deletedRevlogSigs || {}),
  };
  local.deletedRevlogSigs = deletedRevlogSigs;

  local.revlog = (local.revlog || []).filter(
    (r) =>
      !deletedRevlogSigs[`${r.card_id}:${r.reviewed_at_ms}`] &&
      !(r.rev_uid && deletedRevlogSigs[r.rev_uid]),
  );
  const seenRevUids = new Set();
  const seenLegacyRevSigs = new Set();
  for (const r of local.revlog) {
    if (r.rev_uid) seenRevUids.add(r.rev_uid);
    seenLegacyRevSigs.add(`${r.card_id}:${r.reviewed_at_ms}`);
  }
  for (const r of remote.revlog || []) {
    const localByUid = r.card_uid ? localCardByUid.get(r.card_uid) : null;
    const mappedCardId = localByUid?.id || remoteCardIdToLocalId[r.card_id] || r.card_id;
    const remoteOrigSig = `${r.card_id}:${r.reviewed_at_ms}`;
    const sig = `${mappedCardId}:${r.reviewed_at_ms}`;
    if (
      (r.rev_uid && (seenRevUids.has(r.rev_uid) || deletedRevlogSigs[r.rev_uid])) ||
      seenLegacyRevSigs.has(sig) ||
      deletedRevlogSigs[sig] ||
      deletedRevlogSigs[remoteOrigSig]
    ) {
      continue;
    }
    if (r.rev_uid) seenRevUids.add(r.rev_uid);
    seenLegacyRevSigs.add(sig);
    local.revlog.push({
      ...r,
      card_id: mappedCardId,
      card_uid: r.card_uid || localCardById.get(mappedCardId)?.uid || undefined,
    });
  }
  const effectiveXpResetMs = Math.max(lpUndoTs, rpUndoTs);
  if (effectiveXpResetMs > 0) {
    for (const r of local.revlog) {
      if (Number(r.reviewed_at_ms || 0) <= effectiveXpResetMs && Number(r.xp_earned || 0) > 0) {
        r.xp_earned = 0;
      }
    }
  }
  local.revlog.sort((a, b) => Number(a.reviewed_at_ms || 0) - Number(b.reviewed_at_ms || 0));

  const deletedExamPlans = {
    ...(local.deletedExamPlans || {}),
    ...(remote.deletedExamPlans || {}),
  };
  for (const k of Object.keys(deletedExamPlans)) {
    deletedExamPlans[k] = Math.max(
      Number(local.deletedExamPlans?.[k] || 0),
      Number(remote.deletedExamPlans?.[k] || 0),
    );
  }
  local.deletedExamPlans = deletedExamPlans;

  const mergedExamPlans = {};
  const allExamKeys = new Set([
    ...Object.keys(local.examPlans || {}),
    ...Object.keys(remote.examPlans || {}),
  ]);
  for (const k of allExamKeys) {
    const lpPlan = local.examPlans?.[k];
    const rpPlan = remote.examPlans?.[k];
    const lpTs = Number(lpPlan?.updatedAtMs || lpPlan?.updated_at_ms || lpPlan?.createdAtMs || 0);
    const rpTs = Number(rpPlan?.updatedAtMs || rpPlan?.updated_at_ms || rpPlan?.createdAtMs || 0);
    const chosen = !lpPlan ? rpPlan : !rpPlan ? lpPlan : rpTs > lpTs ? rpPlan : lpPlan;
    const chosenTs = Math.max(lpTs, rpTs);
    if (Number(deletedExamPlans[k] || 0) >= chosenTs && Number(deletedExamPlans[k] || 0) > 0) {
      continue;
    }
    if (chosen) {
      const remappedPlan = { ...chosen };
      let targetKey = k;
      if (
        remappedPlan.scopeType === 'deck' &&
        remappedPlan.deckId &&
        chosen === rpPlan &&
        remoteDeckIdToLocalId[remappedPlan.deckId]
      ) {
        remappedPlan.deckId = remoteDeckIdToLocalId[remappedPlan.deckId];
        targetKey = `deck:${remappedPlan.deckId}`;
        remappedPlan.key = targetKey;
      }
      if (Number(deletedExamPlans[targetKey] || 0) >= chosenTs && Number(deletedExamPlans[targetKey] || 0) > 0) {
        continue;
      }
      const existingAtTarget = mergedExamPlans[targetKey];
      const existingTs = Number(
        existingAtTarget?.updatedAtMs ||
          existingAtTarget?.updated_at_ms ||
          existingAtTarget?.createdAtMs ||
          0,
      );
      if (!existingAtTarget || chosenTs >= existingTs) {
        mergedExamPlans[targetKey] = remappedPlan;
      }
    }
  }
  local.examPlans = mergedExamPlans;
  if (local.folderMeta || remote.folderMeta) {
    const mergedFolderMeta = { ...(local.folderMeta || {}) };
    for (const [fPath, rMeta] of Object.entries(remote.folderMeta || {})) {
      if (!rMeta || typeof rMeta !== 'object') continue;
      const lMeta = mergedFolderMeta[fPath];
      if (!lMeta || Number(rMeta.updated_at_ms || 0) > Number(lMeta.updated_at_ms || 0)) {
        mergedFolderMeta[fPath] = { ...rMeta };
      }
    }
    local.folderMeta = mergedFolderMeta;
  }
  if (remote.vacation && typeof remote.vacation === 'object') {
    if (Number(remote.vacation.updatedAtMs || 0) > Number(local.vacation?.updatedAtMs || 0)) {
      local.vacation = remote.vacation;
    }
  }

  local.lastModifiedMs = Math.max(
    Number(local.lastModifiedMs || 0),
    Number(remote.lastModifiedMs || 0),
  );

  return local;
}

registerOnAG({
  ensureStableSyncIds,
  mergeAccountStatesBidirectional,
});
