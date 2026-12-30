/**
 * ============================================================================
 * FAROLINGO — Lixeira com Restauração em 1 Clique
 * Arquivo: js/core/trash-bin.js
 * ============================================================================
 *
 * Evita perda acidental de baralhos, pastas ou cartões:
 *   - Ao excluir qualquer cartão, baralho ou pasta, move o conteúdo completo
 *     (incluindo histórico FSRS e imagens) para `state.trash`.
 *   - Permite restaurar com 1 clique para o local original ou esvaziar a lixeira
 *     quando desejar liberar espaço.
 */

import { registerOnAG } from '../env.js';
import { generateUniqueStableId } from './identity.js';
import { normalizeMaterialFolderPath } from './materials-tree.js';

const TRASH_RETENTION_MS = 60 * 86_400_000; // 60 dias

function normalizeNextId(state, key, items) {
  const current = Number(state[key]);
  let next = Number.isSafeInteger(current) && current >= 1 ? current : 1;
  for (const item of Array.isArray(items) ? items : []) {
    const id = Number(item?.id);
    if (!Number.isSafeInteger(id) || id < 0 || id >= Number.MAX_SAFE_INTEGER) continue;
    next = Math.max(next, id + 1);
  }
  state[key] = next;
  return next;
}

function takeNextId(state, key, items) {
  const id = normalizeNextId(state, key, items);
  state[key] = id + 1;
  return id;
}

function restoreNumericId(state, key, items, preferredId, collision) {
  const next = normalizeNextId(state, key, items);
  const preferred = Number(preferredId);
  if (
    !collision &&
    Number.isSafeInteger(preferred) &&
    preferred >= 0 &&
    preferred < Number.MAX_SAFE_INTEGER
  ) {
    state[key] = Math.max(next, preferred + 1);
    return preferred;
  }
  const id = next;
  state[key] = id + 1;
  return id;
}

export function ensureTrashState(state, nowMs = Date.now()) {
  if (!state.trash || typeof state.trash !== 'object') {
    state.trash = { decks: [], cards: [], materials: [] };
  }
  if (!Array.isArray(state.trash.decks)) state.trash.decks = [];
  if (!Array.isArray(state.trash.cards)) state.trash.cards = [];
  if (!Array.isArray(state.trash.materials)) state.trash.materials = [];

  // Limpa itens expirados (> 60 dias) automaticamente
  const cutoff = nowMs - TRASH_RETENTION_MS;
  state.trash.decks = state.trash.decks.filter((d) => Number(d.deleted_at_ms || nowMs) >= cutoff);
  state.trash.cards = state.trash.cards.filter((c) => Number(c.deleted_at_ms || nowMs) >= cutoff);
  state.trash.materials = state.trash.materials.filter(
    (m) => Number(m.deleted_at_ms || nowMs) >= cutoff,
  );
  return state.trash;
}

/** Move um ou mais cartões individuais para a Lixeira. */
export function moveCardsToTrash(state, cardIdsIterable, nowMs = Date.now()) {
  const effectiveNowMs = Math.max(Number(nowMs), Number(state.trashEmptiedAtMs || 0) + 1);
  const trash = ensureTrashState(state, effectiveNowMs);
  const idSet = new Set(Array.from(cardIdsIterable, (n) => Number(n)));
  if (idSet.size === 0) return 0;

  const deckMap = Object.fromEntries((state.decks || []).map((d) => [d.id, d]));
  const removedCards = [];
  const remainingCards = [];

  for (const card of state.cards || []) {
    if (idSet.has(card.id)) {
      const originDeck = deckMap[card.deck_id];
      removedCards.push({
        ...card,
        trash_card_id: generateUniqueStableId('trash-card', [...removedCards, ...trash.cards], 'trash_card_id'),
        deleted_at_ms: effectiveNowMs,
        original_deck_id: card.deck_id,
        original_deck_uid: originDeck?.uid || '',
        original_deck_title: originDeck?.title || 'Baralho Restaurado',
        original_deck_icon: originDeck?.icon || '📚',
        original_deck_color: originDeck?.color || '#6366f1',
      });
    } else {
      remainingCards.push(card);
    }
  }

  if (removedCards.length > 0) {
    state.cards = remainingCards;
    trash.cards = [...removedCards, ...trash.cards].slice(0, 500);
  }
  return removedCards.length;
}

/** Move um ou mais baralhos (com todos os seus cartões) para a Lixeira. */
export function moveDecksToTrash(state, deckIdsIterable, nowMs = Date.now()) {
  const effectiveNowMs = Math.max(Number(nowMs), Number(state.trashEmptiedAtMs || 0) + 1);
  const trash = ensureTrashState(state, effectiveNowMs);
  const idSet = new Set(Array.from(deckIdsIterable, (n) => Number(n)));
  if (idSet.size === 0) return 0;

  const targetDecks = (state.decks || []).filter((d) => idSet.has(d.id));
  if (targetDecks.length === 0) return 0;

  const bundles = targetDecks.map((deck) => ({
    trash_id: generateUniqueStableId('trash-deck', trash.decks, 'trash_id'),
    deleted_at_ms: effectiveNowMs,
    deck: { ...deck },
    cards: (state.cards || []).filter((c) => c.deck_id === deck.id).map((c) => ({ ...c })),
  }));

  state.cards = (state.cards || []).filter((c) => !idSet.has(c.deck_id));
  state.decks = (state.decks || []).filter((d) => !idSet.has(d.id));
  trash.decks = [...bundles, ...trash.decks].slice(0, 150);
  return bundles.length;
}

/** Restaura um baralho inteiro (e seus cartões) da Lixeira. */
export function restoreDeckFromTrash(state, trashId, nowMs = Date.now()) {
  const trash = ensureTrashState(state, nowMs);
  if (!Array.isArray(state.decks)) state.decks = [];
  if (!Array.isArray(state.cards)) state.cards = [];
  const idx = trash.decks.findIndex((b) => String(b.trash_id) === String(trashId));
  if (idx === -1) return null;

  const [bundle] = trash.decks.splice(idx, 1);
  if (!state.restoredTrashLog || typeof state.restoredTrashLog !== 'object') {
    state.restoredTrashLog = {};
  }
  const deckTrashKey = bundle.deck.uid || bundle.deck.slug || bundle.trash_id || bundle.deck.title;
  state.restoredTrashLog[`deck:${deckTrashKey}`] = nowMs;
  if (state.purgedTrashLog && typeof state.purgedTrashLog === 'object') {
    delete state.purgedTrashLog[`deck:${deckTrashKey}`];
    if (bundle.deck.slug) delete state.purgedTrashLog[`deck:${bundle.deck.slug}`];
    if (bundle.deck.title) delete state.purgedTrashLog[`deck:${bundle.deck.title}`];
  }

  const restoredDeckUid = bundle.deck.uid || '';
  const existingDeck = restoredDeckUid
    ? state.decks.find((d) => d.uid === restoredDeckUid)
    : null;
  let restoredDeck = existingDeck;

  if (!restoredDeck) {
    const idCollision = state.decks.some((d) => d.id === bundle.deck.id);
    const nextDeckId = restoreNumericId(
      state,
      'nextDeckId',
      state.decks,
      bundle.deck.id,
      idCollision,
    );
    const nextUid = restoredDeckUid || generateUniqueStableId('deck', state.decks, 'uid');
    const nextSlug = bundle.deck.slug && !state.decks.some((d) => d.slug === bundle.deck.slug)
      ? bundle.deck.slug
      : generateUniqueStableId('deck', state.decks, 'slug');
    restoredDeck = {
      ...bundle.deck,
      id: nextDeckId,
      uid: nextUid,
      slug: nextSlug,
      updated_at_ms: nowMs,
    };
    state.decks.push(restoredDeck);
  } else {
    restoredDeck.updated_at_ms = nowMs;
  }

  const usedCardIds = new Set((state.cards || []).map((c) => c.id));
  let restoredCardsCount = 0;

  for (const rawCard of bundle.cards || []) {
    if (rawCard.uid && state.cards.some((card) => card.uid === rawCard.uid)) continue;
    const restoredUid = rawCard.uid || generateUniqueStableId('card', state.cards, 'uid');
    const newId = restoreNumericId(
      state,
      'nextCardId',
      state.cards,
      rawCard.id,
      usedCardIds.has(rawCard.id),
    );
    usedCardIds.add(newId);
    const cKey = rawCard.uid || `${restoredDeck.title || ''}::${rawCard.front || ''}`;
    state.restoredTrashLog[`card:${cKey}`] = nowMs;
    if (state.purgedTrashLog && typeof state.purgedTrashLog === 'object') {
      delete state.purgedTrashLog[`card:${cKey}`];
    }
    state.cards.push({
      ...rawCard,
      id: newId,
      uid: restoredUid,
      deck_id: restoredDeck.id,
      updated_at_ms: nowMs,
    });
    restoredCardsCount += 1;
  }

  return {
    deck: restoredDeck,
    restoredCardsCount,
  };
}

/** Restaura um cartão individual da Lixeira para seu baralho original (ou recria o baralho). */
export function restoreCardFromTrash(state, trashCardKey, nowMs = Date.now()) {
  const trash = ensureTrashState(state, nowMs);
  const idx = trash.cards.findIndex(
    (c) => String(c.trash_card_id) === String(trashCardKey) || Number(c.id) === Number(trashCardKey),
  );
  if (idx === -1) return null;

  const [trashed] = trash.cards.splice(idx, 1);
  if (!state.restoredTrashLog || typeof state.restoredTrashLog !== 'object') {
    state.restoredTrashLog = {};
  }
  const cardTrashKey = trashed.uid || `${trashed.original_deck_title || ''}::${trashed.front || ''}`;
  state.restoredTrashLog[`card:${cardTrashKey}`] = nowMs;
  if (state.purgedTrashLog && typeof state.purgedTrashLog === 'object') {
    delete state.purgedTrashLog[`card:${cardTrashKey}`];
  }

  if (!Array.isArray(state.decks)) state.decks = [];
  if (!Array.isArray(state.cards)) state.cards = [];
  const originalDeckUid = trashed.original_deck_uid || '';
  let targetDeck = originalDeckUid
    ? state.decks.find((d) => d.uid === originalDeckUid)
    : null;
  if (!targetDeck && !originalDeckUid) {
    // Compatibilidade limitada com lixeiras antigas sem UID do baralho.
    const byId = state.decks.find((d) => d.id === trashed.original_deck_id);
    if (byId && String(byId.title || '') === String(trashed.original_deck_title || '')) {
      targetDeck = byId;
    }
  }

  if (!targetDeck) {
    const newDeckId = takeNextId(state, 'nextDeckId', state.decks);
    targetDeck = {
      id: newDeckId,
      uid: generateUniqueStableId('deck', state.decks, 'uid'),
      slug: generateUniqueStableId('deck', state.decks, 'slug'),
      title: trashed.original_deck_title || 'Baralho Restaurado',
      description: 'Restaurado da Lixeira',
      category: (trashed.original_deck_title || 'Geral').split('::')[0],
      icon: trashed.original_deck_icon || '📚',
      color: trashed.original_deck_color || '#6366f1',
      unit_order: (state.decks || []).length + 1,
      crowns: 0,
      created_at: nowMs,
      updated_at_ms: nowMs,
    };
    state.decks.push(targetDeck);
  }

  const idCollision = (state.cards || []).some((c) => c.id === trashed.id);
  const finalCardId = restoreNumericId(
    state,
    'nextCardId',
    state.cards,
    trashed.id,
    idCollision,
  );

  const cleanCard = { ...trashed };
  delete cleanCard.trash_card_id;
  delete cleanCard.deleted_at_ms;
  delete cleanCard.original_deck_id;
  delete cleanCard.original_deck_uid;
  delete cleanCard.original_deck_title;
  delete cleanCard.original_deck_icon;
  delete cleanCard.original_deck_color;

  const existingRestoredCard = cleanCard.uid
    ? state.cards.find((card) => card.uid === cleanCard.uid)
    : null;
  if (existingRestoredCard) {
    return { card: existingRestoredCard, deck: targetDeck, alreadyRestored: true };
  }
  const restored = {
    ...cleanCard,
    id: finalCardId,
    uid: cleanCard.uid || generateUniqueStableId('card', state.cards, 'uid'),
    deck_id: targetDeck.id,
    updated_at_ms: nowMs,
  };
  state.cards.push(restored);

  return { card: restored, deck: targetDeck };
}

/**
 * Resolve os dois cliques do botão de exclusão de um material. A primeira
 * chamada pede confirmação; a segunda produz a rota individual da API.
 */
export function getMaterialDeleteAction(confirmation = '', item = {}) {
  const itemId = String(item?.id ?? '');
  if (!itemId) return { type: 'invalid' };
  if (String(confirmation ?? '') !== itemId) {
    return { type: 'confirm', itemId };
  }
  return {
    type: 'delete',
    itemId,
    url: `/api/materials/${encodeURIComponent(itemId)}`,
  };
}

/** Move um ou mais materiais (HTML, PDF, anotação, imagem) para a Lixeira. */
export function moveMaterialsToTrash(state, materialIdsIterable, nowMs = Date.now()) {
  const effectiveNowMs = Math.max(Number(nowMs), Number(state.trashEmptiedAtMs || 0) + 1);
  const trash = ensureTrashState(state, effectiveNowMs);
  const idSet = new Set(Array.from(materialIdsIterable, (n) => Number(n)));
  if (idSet.size === 0) return 0;

  const removed = [];
  const remaining = [];
  for (const mat of state.materials || []) {
    if (idSet.has(mat.id)) {
      removed.push({
        ...mat,
        trash_material_id: generateUniqueStableId(
          'trash-material',
          [...removed, ...trash.materials],
          'trash_material_id',
        ),
        deleted_at_ms: effectiveNowMs,
      });
    } else {
      remaining.push(mat);
    }
  }

  if (removed.length > 0) {
    state.materials = remaining;
    trash.materials = [...removed, ...trash.materials].slice(0, 150);
  }
  return removed.length;
}

function restoreMaterialFolderHierarchy(state, rawFolder, nowMs) {
  const folder = normalizeMaterialFolderPath(rawFolder || '');
  if (!folder) return;
  if (!Array.isArray(state.materialFolders)) state.materialFolders = [];
  if (!state.materialFolderCreatedAt || typeof state.materialFolderCreatedAt !== 'object') {
    state.materialFolderCreatedAt = {};
  }
  if (!state.deletedMaterialFolders || typeof state.deletedMaterialFolders !== 'object') {
    state.deletedMaterialFolders = {};
  }

  let current = '';
  for (const part of folder.split('::')) {
    current = current ? `${current}::${part}` : part;
    // A restauração é uma ação posterior à exclusão: recria apenas os
    // ancestrais necessários e remove os tombstones correspondentes.
    state.materialFolderCreatedAt[current] = Math.max(
      Number(state.materialFolderCreatedAt[current] || 0),
      nowMs,
    );
    delete state.deletedMaterialFolders[current];
    if (!state.materialFolders.includes(current)) state.materialFolders.push(current);
  }
}

/** Restaura um material da Lixeira para sua pasta original. */
export function restoreMaterialFromTrash(state, trashMaterialKey, nowMs = Date.now()) {
  const trash = ensureTrashState(state, nowMs);
  const idx = trash.materials.findIndex(
    (m) =>
      String(m.trash_material_id) === String(trashMaterialKey) ||
      Number(m.id) === Number(trashMaterialKey),
  );
  if (idx === -1) return null;

  const [trashed] = trash.materials.splice(idx, 1);
  if (!state.restoredTrashLog || typeof state.restoredTrashLog !== 'object') {
    state.restoredTrashLog = {};
  }
  const matTrashKey = trashed.uid || `${trashed.folder || ''}::${trashed.title || ''}`;
  state.restoredTrashLog[`mat:${matTrashKey}`] = nowMs;
  if (state.purgedTrashLog && typeof state.purgedTrashLog === 'object') {
    delete state.purgedTrashLog[`mat:${matTrashKey}`];
  }

  if (!Array.isArray(state.materials)) state.materials = [];
  const idCollision = state.materials.some((m) => m.id === trashed.id);
  const finalId = restoreNumericId(
    state,
    'nextMaterialId',
    state.materials,
    trashed.id,
    idCollision,
  );

  const clean = { ...trashed };
  delete clean.trash_material_id;
  delete clean.deleted_at_ms;
  restoreMaterialFolderHierarchy(state, clean.folder, nowMs);

  const existingMaterial = clean.uid
    ? state.materials.find((material) => material.uid === clean.uid)
    : null;
  if (existingMaterial) return { material: existingMaterial, alreadyRestored: true };
  const restored = {
    ...clean,
    id: finalId,
    uid: clean.uid || generateUniqueStableId('mat', state.materials, 'uid'),
    updated_at_ms: nowMs,
  };
  state.materials.push(restored);
  return { material: restored };
}

export function getTrashSummary(state, nowMs = Date.now()) {
  const trash = ensureTrashState(state, nowMs);
  const decksCount = trash.decks.length;
  const cardsCount = trash.cards.length;
  const materialsCount = trash.materials.length;
  return {
    decksCount,
    cardsCount,
    materialsCount,
    totalItems: decksCount + cardsCount + materialsCount,
  };
}

registerOnAG({
  ensureTrashState,
  getTrashSummary,
  getMaterialDeleteAction,
  moveCardsToTrash,
  moveDecksToTrash,
  moveMaterialsToTrash,
  restoreCardFromTrash,
  restoreDeckFromTrash,
  restoreMaterialFromTrash,
});
