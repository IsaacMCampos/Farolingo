/**
 * ============================================================================
 * FAROLINGO — Rotas da Lixeira com Restauração em 1 Clique
 * Arquivo: js/api/routes/15-trash.js
 * ============================================================================
 */

import { addRoute } from '../router.js';
import { hydrateLocalCard, jsonResponse, saveStateAsync } from '../storage.js';
import {
  ensureTrashState,
  getTrashSummary,
  restoreCardFromTrash,
  restoreDeckFromTrash,
  restoreMaterialFromTrash,
} from '../../core/trash-bin.js';

// Listar itens atuais na Lixeira
addRoute(
  ({ pathname, method }) => pathname === '/api/trash' && method === 'GET',
  async ({ nowMs, state }) => {
    const trash = ensureTrashState(state, nowMs);
    const decks = trash.decks.map((b) => ({
      trash_id: b.trash_id,
      deleted_at_ms: b.deleted_at_ms,
      title: b.deck?.title || 'Baralho',
      icon: b.deck?.icon || '📚',
      color: b.deck?.color || '#6366f1',
      cardsCount: Array.isArray(b.cards) ? b.cards.length : 0,
    }));

    const cards = trash.cards.slice(0, 200).map((c) => ({
      trash_card_id: c.trash_card_id || String(c.id),
      id: c.id,
      front: c.front,
      back: c.back,
      original_deck_title: c.original_deck_title || 'Baralho',
      deleted_at_ms: c.deleted_at_ms,
    }));

    const materials = (trash.materials || []).slice(0, 150).map((m) => ({
      trash_material_id: m.trash_material_id || String(m.id),
      id: m.id,
      title: m.title || 'Material',
      folder: m.folder || '',
      kind: m.kind || 'html',
      deleted_at_ms: m.deleted_at_ms,
    }));

    return jsonResponse({
      summary: getTrashSummary(state, nowMs),
      decks,
      cards,
      materials,
    });
  },
);

// Restaurar baralho completo
addRoute(
  ({ pathname, method }) => pathname === '/api/trash/restore-deck' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const res = restoreDeckFromTrash(state, body.trashId, nowMs);
    if (!res) return jsonResponse({ error: 'Item não encontrado na lixeira.' }, 404);
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      deck: res.deck,
      restoredCardsCount: res.restoredCardsCount,
      summary: getTrashSummary(state, nowMs),
    });
  },
);

// Restaurar cartão individual
addRoute(
  ({ pathname, method }) => pathname === '/api/trash/restore-card' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const res = restoreCardFromTrash(state, body.trashCardId ?? body.cardId, nowMs);
    if (!res) return jsonResponse({ error: 'Cartão não encontrado na lixeira.' }, 404);
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      card: hydrateLocalCard(res.card, nowMs),
      deck: res.deck,
      summary: getTrashSummary(state, nowMs),
    });
  },
);

// Restaurar material individual (HTML, PDF, anotação, imagem)
addRoute(
  ({ pathname, method }) => pathname === '/api/trash/restore-material' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const res = restoreMaterialFromTrash(state, body.trashMaterialId ?? body.materialId, nowMs);
    if (!res) return jsonResponse({ error: 'Material não encontrado na lixeira.' }, 404);
    await saveStateAsync(state);
    return jsonResponse({
      ok: true,
      material: {
        id: res.material.id,
        title: res.material.title,
        folder: res.material.folder,
        kind: res.material.kind,
      },
      summary: getTrashSummary(state, nowMs),
    });
  },
);

function recordPurgedDeckBundle(purgedLog, bundle, nowMs) {
  if (!bundle?.deck) return;
  const d = bundle.deck;
  if (d.uid) purgedLog[`deck:${d.uid}`] = nowMs;
  if (d.slug) purgedLog[`deck:${d.slug}`] = nowMs;
  if (bundle.trash_id) purgedLog[`deck:${bundle.trash_id}`] = nowMs;
  if (d.title) purgedLog[`deck:${d.title}`] = nowMs;
  for (const c of bundle.cards || []) {
    if (c?.uid) purgedLog[`card:${c.uid}`] = nowMs;
    if (d.title && c?.front) purgedLog[`card:${d.title}::${c.front}`] = nowMs;
  }
}

function recordPurgedCard(purgedLog, card, nowMs) {
  if (!card) return;
  if (card.uid) purgedLog[`card:${card.uid}`] = nowMs;
  if (card.trash_card_id) purgedLog[`card:${card.trash_card_id}`] = nowMs;
  const sig = `${card.original_deck_title || ''}::${card.front || ''}`;
  purgedLog[`card:${sig}`] = nowMs;
}

function recordPurgedMaterial(purgedLog, mat, nowMs) {
  if (!mat) return;
  if (mat.uid) purgedLog[`mat:${mat.uid}`] = nowMs;
  if (mat.trash_material_id) purgedLog[`mat:${mat.trash_material_id}`] = nowMs;
  const sig = `${mat.folder || ''}::${mat.title || ''}`;
  purgedLog[`mat:${sig}`] = nowMs;
}

// Excluir permanentemente 1 item ou esvaziar lixeira
addRoute(
  ({ pathname, method }) =>
    (pathname === '/api/trash/empty' || pathname === '/api/trash/delete-item') &&
    method === 'POST',
  async ({ pathname, body, nowMs, state }) => {
    const trash = ensureTrashState(state, nowMs);
    if (!state.purgedTrashLog || typeof state.purgedTrashLog !== 'object') {
      state.purgedTrashLog = {};
    }
    const purgedLog = state.purgedTrashLog;

    const deckTrashId = body?.trashId && (!body?.type || body.type === 'deck') ? body.trashId : null;
    const cardTrashId =
      body?.trashCardId || (body?.type === 'card' ? body?.trashId || body?.id : null);
    const matTrashId =
      body?.trashMaterialId || (body?.type === 'material' ? body?.trashId || body?.id : null);

    if (deckTrashId) {
      const removed = trash.decks.filter((b) => String(b.trash_id) === String(deckTrashId));
      removed.forEach((b) => recordPurgedDeckBundle(purgedLog, b, nowMs));
      trash.decks = trash.decks.filter((b) => String(b.trash_id) !== String(deckTrashId));
    } else if (cardTrashId) {
      const removed = trash.cards.filter(
        (c) => String(c.trash_card_id || c.id) === String(cardTrashId),
      );
      removed.forEach((c) => recordPurgedCard(purgedLog, c, nowMs));
      trash.cards = trash.cards.filter(
        (c) => String(c.trash_card_id || c.id) !== String(cardTrashId),
      );
    } else if (matTrashId) {
      const removed = trash.materials.filter(
        (m) => String(m.trash_material_id || m.id) === String(matTrashId),
      );
      removed.forEach((m) => recordPurgedMaterial(purgedLog, m, nowMs));
      trash.materials = trash.materials.filter(
        (m) => String(m.trash_material_id || m.id) !== String(matTrashId),
      );
    } else if (pathname === '/api/trash/empty') {
      (trash.decks || []).forEach((b) => recordPurgedDeckBundle(purgedLog, b, nowMs));
      (trash.cards || []).forEach((c) => recordPurgedCard(purgedLog, c, nowMs));
      (trash.materials || []).forEach((m) => recordPurgedMaterial(purgedLog, m, nowMs));
      state.trash = { decks: [], cards: [], materials: [] };
      state.trashEmptiedAtMs = nowMs;
    } else {
      return jsonResponse({ error: 'Informe o identificador do item a excluir da Lixeira.' }, 400);
    }
    await saveStateAsync(state);
    return jsonResponse({ ok: true, summary: getTrashSummary(state, nowMs) });
  },
);
