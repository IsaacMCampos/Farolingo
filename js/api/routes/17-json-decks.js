/**
 * ============================================================================
 * FAROLINGO — Rotas Locais de Importação e Exportação JSON com Pastas/Subpastas
 * Arquivo: js/api/routes/17-json-decks.js
 * ============================================================================
 */

import {
  buildReverseSiblingCard,
  expandMultiClozeSiblings,
} from '../../core/anki-power-features.js';
import {
  exportHierarchicalDecksJson,
  normalizeHierarchyPath,
  parseHierarchicalDecksJson,
} from '../../core/json-deck-importer.js';
import { addRoute } from '../router.js';
import {
  createSafetySnapshot,
  getStorageHealthStatus,
  jsonResponse,
  listSafetySnapshots,
  restoreSafetySnapshot,
  saveStateAsync,
} from '../storage.js';

function commitParsedHierarchicalDecks(state, parsed, { nowMs = Date.now(), mergeExisting = true } = {}) {
  const existingDeckByLowerPath = new Map();
  if (mergeExisting) {
    for (const d of state.decks || []) {
      const clean = normalizeHierarchyPath(d.title);
      if (clean) {
        existingDeckByLowerPath.set(clean.toLowerCase(), d);
      }
    }
  }

  let createdDecksCount = 0;
  let reusedDecksCount = 0;
  let importedCardsCount = 0;
  let updatedCardsCount = 0;
  let skippedDuplicatesCount = 0;
  const touchedDeckIds = [];

  for (let dIdx = 0; dIdx < parsed.decks.length; dIdx++) {
    const entry = parsed.decks[dIdx];
    const cleanPath = normalizeHierarchyPath(entry.path);
    const lowerKey = cleanPath.toLowerCase();

    let targetDeck = mergeExisting ? existingDeckByLowerPath.get(lowerKey) : null;
    if (!targetDeck) {
      const newDeckId = state.nextDeckId++;
      targetDeck = {
        id: newDeckId,
        uid: `deck-${nowMs}-${newDeckId}-${dIdx}`,
        slug: `json-deck-${nowMs}-${dIdx}`,
        title: cleanPath,
        description: entry.description || 'Baralho organizado em pastas estilo Anki.',
        category: cleanPath.includes('::') ? cleanPath.split('::')[0] : 'Personalizado',
        icon: entry.icon || (cleanPath.includes('::') ? '📘' : '📁'),
        color: entry.color || '#6366f1',
        unit_order: state.decks.length + 1,
        crowns: 0,
        created_at: nowMs,
        updated_at_ms: nowMs,
      };
      state.decks.push(targetDeck);
      existingDeckByLowerPath.set(lowerKey, targetDeck);
      createdDecksCount++;
    } else {
      reusedDecksCount++;
      targetDeck.updated_at_ms = nowMs;
    }

    touchedDeckIds.push(targetDeck.id);

    const normalizeFrontKey = (cardObj) =>
      `${String(cardObj?.front || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase()}|||${Number(cardObj?.card_ord || 0)}|||${cardObj?.is_reversed_sibling ? 'rev' : 'fwd'}`;

    const existingByFrontKey = new Map();
    const existingSignatures = new Set();
    if (mergeExisting) {
      for (const existingCard of state.cards || []) {
        if (existingCard.deck_id === targetDeck.id) {
          const sig = `${String(existingCard.front || '').trim()}|||${String(existingCard.back || '').trim()}|||${String(existingCard.quiz_answer || '').trim()}|||${JSON.stringify(existingCard.distractors || [])}|||${String(existingCard.image_url || '').slice(0, 120)}`;
          existingSignatures.add(sig);
          const fk = normalizeFrontKey(existingCard);
          if (!existingByFrontKey.has(fk)) {
            existingByFrontKey.set(fk, existingCard);
          }
        }
      }
    }

    const expandedEntryCards = entry.cards.flatMap((rawC) =>
      expandMultiClozeSiblings(rawC, nowMs),
    );

    for (let cIdx = 0; cIdx < expandedEntryCards.length; cIdx++) {
      const c = expandedEntryCards[cIdx];
      const sig = `${String(c.front || '').trim()}|||${String(c.back || '').trim()}|||${String(c.quiz_answer || '').trim()}|||${JSON.stringify(c.distractors || [])}|||${String(c.image_url || '').slice(0, 120)}`;
      if (mergeExisting && existingSignatures.has(sig)) {
        skippedDuplicatesCount++;
        continue;
      }

      const fk = normalizeFrontKey(c);
      const existingSameFront = mergeExisting ? existingByFrontKey.get(fk) : null;
      if (existingSameFront) {
        // Atualiza conteúdo revisado/aprofundado preservando 100% do histórico FSRS do cartão!
        existingSameFront.title = c.title || existingSameFront.title;
        existingSameFront.front = c.front || existingSameFront.front;
        existingSameFront.back = c.back || existingSameFront.back;
        if (c.is_mental_speed !== undefined) {
          existingSameFront.is_mental_speed = Boolean(c.is_mental_speed);
        }
        if (c.mental_answer !== undefined && c.mental_answer !== '') {
          existingSameFront.mental_answer = c.mental_answer;
        }
        if (Array.isArray(c.mental_steps) && c.mental_steps.length > 0) {
          existingSameFront.mental_steps = c.mental_steps;
        }
        if (c.quiz_answer !== undefined) existingSameFront.quiz_answer = c.quiz_answer;
        if (c.explanation) existingSameFront.explanation = c.explanation;
        if (c.mnemonic) existingSameFront.mnemonic = c.mnemonic;
        if (c.hint) existingSameFront.hint = c.hint;
        if (Array.isArray(c.distractors) && c.distractors.length > 0) {
          existingSameFront.distractors = c.distractors;
        }
        if (c.word_bank) existingSameFront.word_bank = c.word_bank;
        if (c.cloze_sentence) existingSameFront.cloze_sentence = c.cloze_sentence;
        if (c.cloze_target) existingSameFront.cloze_target = c.cloze_target;
        if (c.match_left) existingSameFront.match_left = c.match_left;
        if (c.match_right) existingSameFront.match_right = c.match_right;
        if (c.image_url) existingSameFront.image_url = c.image_url;
        if (c.image_caption) existingSameFront.image_caption = c.image_caption;
        if (c.mindmap) existingSameFront.mindmap = c.mindmap;
        if (c.molecule_3d) existingSameFront.molecule_3d = c.molecule_3d;
        if (Array.isArray(c.variants) && c.variants.length > 0) {
          existingSameFront.variants = c.variants;
        }
        if (c.html_content) existingSameFront.html_content = c.html_content;
        if (Array.isArray(c.tags) && c.tags.length > 0) {
          existingSameFront.tags = Array.from(
            new Set([...(existingSameFront.tags || []), ...c.tags]),
          );
        }
        existingSameFront.updated_at_ms = nowMs;
        existingSignatures.add(sig);
        updatedCardsCount++;
        continue;
      }

      existingSignatures.add(sig);
      const cardId = state.nextCardId++;
      const inserted = {
        ...c,
        id: cardId,
        uid: `card-${nowMs}-${cardId}`,
        deck_id: targetDeck.id,
        position: cIdx,
        state: 'new',
        stability: 0,
        difficulty: 5.0,
        ease_factor: 2.5,
        interval_days: 0,
        reps: 0,
        lapses: 0,
        suspended: false,
        taught: c.card_type === 'html_interactive',
        due_ms: nowMs,
        last_review_ms: 0,
        updated_at_ms: nowMs,
        leeched: false,
      };
      state.cards.push(inserted);
      importedCardsCount++;

      if (c.reverse === true || c.note_type === 'basic_reversed') {
        const rev = buildReverseSiblingCard(
          inserted,
          state.cards.filter((x) => x.deck_id === targetDeck.id),
          nowMs,
        );
        if (rev) {
          const revId = state.nextCardId++;
          state.cards.push({ ...rev, id: revId, uid: `card-${nowMs}-${revId}` });
          importedCardsCount++;
        }
      }
    }
  }

  return {
    createdDecksCount,
    reusedDecksCount,
    importedCardsCount,
    updatedCardsCount,
    skippedDuplicatesCount,
    firstDeckId: touchedDeckIds[0] || null,
    touchedDeckIds,
  };
}

addRoute(
  ({ pathname, method }) => pathname === '/api/import/json-decks/preview' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const rawSource = body?.rawJson !== undefined ? body.rawJson : body?.data;
    const parsed = parseHierarchicalDecksJson(rawSource, {
      rootPrefix: body?.rootPrefix || '',
      fallbackDeckTitle: body?.fallbackDeckTitle || 'Baralho Importado',
    });
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, 400);
    }

    // Simula exatamente o diff contra uma cópia leve do estado atual (sem tocar no banco!)
    const dryState = {
      nextDeckId: state.nextDeckId || 1,
      nextCardId: state.nextCardId || 1,
      decks: (state.decks || []).map((d) => ({ ...d })),
      cards: (state.cards || []).map((c) => ({
        id: c.id,
        deck_id: c.deck_id,
        front: c.front,
        back: c.back,
        quiz_answer: c.quiz_answer,
        distractors: c.distractors,
        image_url: c.image_url,
        card_ord: c.card_ord,
        is_reversed_sibling: c.is_reversed_sibling,
        tags: c.tags,
      })),
    };
    const diff = commitParsedHierarchicalDecks(dryState, parsed, {
      nowMs,
      mergeExisting: body?.mergeExisting !== false,
    });

    return jsonResponse({
      ok: true,
      totalDecks: parsed.totalDecks,
      totalCards: parsed.totalCards,
      topFolders: parsed.topFolders,
      createdDecksCount: diff.createdDecksCount,
      mergedDecksCount: diff.reusedDecksCount,
      importedCardsCount: diff.importedCardsCount,
      updatedCardsCount: diff.updatedCardsCount,
      skippedDuplicatesCount: diff.skippedDuplicatesCount,
      diff: {
        wouldCreateDecks: diff.createdDecksCount,
        wouldReuseDecks: diff.reusedDecksCount,
        wouldImportCards: diff.importedCardsCount,
        wouldUpdateCards: diff.updatedCardsCount,
        wouldSkipDuplicates: diff.skippedDuplicatesCount,
      },
      decks: parsed.decks.map((d) => ({
        path: d.path,
        leafName: d.leafName,
        folderSegments: d.folderSegments,
        icon: d.icon,
        color: d.color,
        cardCount: d.cards.length,
        sampleCards: d.cards.slice(0, 3).map((c) => ({ front: c.front, back: c.back })),
      })),
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/import/json-decks' && method === 'POST',
  async ({ body, nowMs, state }) => {
    const rawSource = body?.rawJson !== undefined ? body.rawJson : body?.data;
    const parsed = parseHierarchicalDecksJson(rawSource, {
      rootPrefix: body?.rootPrefix || '',
      fallbackDeckTitle: body?.fallbackDeckTitle || 'Baralho Importado',
    });
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, 400);
    }

    const safetySnapshot = await createSafetySnapshot('Antes de importar coleção JSON').catch(
      () => null,
    );

    const result = commitParsedHierarchicalDecks(state, parsed, {
      nowMs,
      mergeExisting: body?.mergeExisting !== false,
    });
    await saveStateAsync(state);

    return jsonResponse({
      ok: true,
      ...result,
      totalDecksInJson: parsed.totalDecks,
      totalCardsInJson: parsed.totalCards,
      topFolders: parsed.topFolders,
      safetySnapshotId: safetySnapshot?.id || null,
    });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/safety-snapshots' && method === 'GET',
  async () => {
    const snapshots = await listSafetySnapshots();
    const health = getStorageHealthStatus();
    return jsonResponse({ ok: true, snapshots, health });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/safety-snapshots/create' && method === 'POST',
  async ({ body }) => {
    const reason = String(body?.reason || 'manual-snapshot').slice(0, 80);
    const snapshot = await createSafetySnapshot(reason);
    return jsonResponse({ ok: true, snapshot });
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/safety-snapshots/restore' && method === 'POST',
  async ({ body }) => {
    if (!body?.snapshotId) {
      return jsonResponse({ error: 'Informe o identificador do ponto de restauração.' }, 400);
    }
    try {
      await restoreSafetySnapshot(String(body.snapshotId));
      return jsonResponse({ ok: true });
    } catch (err) {
      return jsonResponse({ error: err.message || 'Não foi possível restaurar o ponto de segurança.' }, 400);
    }
  },
);

addRoute(
  ({ pathname, method }) => pathname === '/api/export/json-decks' && method === 'GET',
  async ({ url, state }) => {
    const prefix = url.searchParams.get('prefix') || '';
    const payload = exportHierarchicalDecksJson(state.decks || [], state.cards || [], {
      folderPrefix: prefix,
    });
    return jsonResponse(payload);
  },
);

export { commitParsedHierarchicalDecks };
