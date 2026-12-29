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

const TRASH_RETENTION_MS = 60 * 86_400_000; // 60 dias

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
        trash_card_id: `tc-${card.id}-${effectiveNowMs}`,
        deleted_at_ms: effectiveNowMs,
        original_deck_id: card.deck_id,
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

  const bundles = targetDecks.map((deck, idx) => ({
    trash_id: `td-${deck.id}-${effectiveNowMs}-${idx}`,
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

  const existingDeck = (state.decks || []).find((d) => d.title === bundle.deck.title);
  let restoredDeck = existingDeck;

  if (!restoredDeck) {
    const idCollision = (state.decks || []).some((d) => d.id === bundle.deck.id);
    const nextDeckId = idCollision ? state.nextDeckId++ : bundle.deck.id;
    state.nextDeckId = Math.max(Number(state.nextDeckId || 1), Number(nextDeckId) + 1);
    restoredDeck = {
      ...bundle.deck,
      id: nextDeckId,
      uid: bundle.deck.uid || bundle.deck.slug || `deck-${nowMs}-${nextDeckId}`,
      updated_at_ms: nowMs,
    };
    state.decks.push(restoredDeck);
  } else {
    restoredDeck.updated_at_ms = nowMs;
  }

  const usedCardIds = new Set((state.cards || []).map((c) => c.id));
  let restoredCardsCount = 0;

  for (const rawCard of bundle.cards || []) {
    const newId = usedCardIds.has(rawCard.id) ? state.nextCardId++ : rawCard.id;
    usedCardIds.add(newId);
    state.nextCardId = Math.max(Number(state.nextCardId || 1), Number(newId) + 1);
    const cKey = rawCard.uid || `${restoredDeck.title || ''}::${rawCard.front || ''}`;
    state.restoredTrashLog[`card:${cKey}`] = nowMs;
    if (state.purgedTrashLog && typeof state.purgedTrashLog === 'object') {
      delete state.purgedTrashLog[`card:${cKey}`];
    }
    state.cards.push({
      ...rawCard,
      id: newId,
      uid: rawCard.uid || `card-${nowMs}-${newId}`,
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

  let targetDeck =
    (state.decks || []).find((d) => d.id === trashed.original_deck_id) ||
    (state.decks || []).find((d) => d.title === trashed.original_deck_title);

  if (!targetDeck) {
    const newDeckId = state.nextDeckId++;
    targetDeck = {
      id: newDeckId,
      uid: `deck-${nowMs}-${newDeckId}`,
      slug: `restored-${nowMs}`,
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
  const finalCardId = idCollision ? state.nextCardId++ : trashed.id;
  state.nextCardId = Math.max(Number(state.nextCardId || 1), Number(finalCardId) + 1);

  const cleanCard = { ...trashed };
  delete cleanCard.trash_card_id;
  delete cleanCard.deleted_at_ms;
  delete cleanCard.original_deck_id;
  delete cleanCard.original_deck_title;
  delete cleanCard.original_deck_icon;
  delete cleanCard.original_deck_color;

  const restored = {
    ...cleanCard,
    id: finalCardId,
    uid: cleanCard.uid || `card-${nowMs}-${finalCardId}`,
    deck_id: targetDeck.id,
    updated_at_ms: nowMs,
  };
  state.cards.push(restored);

  return { card: restored, deck: targetDeck };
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
        trash_material_id: `tm-${mat.id}-${effectiveNowMs}`,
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
  state.nextMaterialId = Math.max(
    Number(state.nextMaterialId || 1),
    ...state.materials.map((m) => Number(m.id || 0) + 1),
    1,
  );
  const finalId = idCollision ? state.nextMaterialId++ : trashed.id;
  state.nextMaterialId = Math.max(Number(state.nextMaterialId || 1), Number(finalId) + 1);

  const clean = { ...trashed };
  delete clean.trash_material_id;
  delete clean.deleted_at_ms;

  const restored = {
    ...clean,
    id: finalId,
    uid: clean.uid || `mat-${nowMs}-${finalId}`,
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
  moveCardsToTrash,
  moveDecksToTrash,
  moveMaterialsToTrash,
  restoreCardFromTrash,
  restoreDeckFromTrash,
  restoreMaterialFromTrash,
});
